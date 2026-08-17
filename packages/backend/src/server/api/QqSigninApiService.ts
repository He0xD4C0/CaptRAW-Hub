/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable } from '@nestjs/common';
import { IsNull } from 'typeorm';
import * as Misskey from 'misskey-js';
import * as bcrypt from 'bcryptjs';
import { DI } from '@/di-symbols.js';
import type {
	MiMeta,
	SigninsRepository,
	UserProfilesRepository,
	UsersRepository,
} from '@/models/_.js';
import type { MiLocalUser } from '@/models/User.js';
import type { Config } from '@/config.js';
import { getIpHash } from '@/misc/get-ip-hash.js';
import { secureRndstr } from '@/misc/secure-rndstr.js';
import { IdService } from '@/core/IdService.js';
import { bindThis } from '@/decorators.js';
import { RateLimiterService } from '@/server/api/RateLimiterService.js';
import { SigninService } from '@/server/api/SigninService.js';
import { SignupService } from '@/core/SignupService.js';
import { DriveService } from '@/core/DriveService.js';
import { DriveFileEntityService } from '@/core/entities/DriveFileEntityService.js';
import { QqOAuthService } from '@/core/QqOAuthService.js';
import { UserEntityService } from '@/core/entities/UserEntityService.js';
import { LoggerService } from '@/core/LoggerService.js';
import Logger from '@/logger.js';
import type { FastifyReply, FastifyRequest } from 'fastify';

type QqTicket = {
	openId: string;
	unionId: string | null;
	nickname: string;
	avatarUrl: string;
	expiresAt: number;
};

@Injectable()
export class QqSigninApiService {
	private logger: Logger;

	/**
	 * One-time tickets handed to the /qq-signin webui page after a successful
	 * QQ OAuth callback. They carry the resolved OpenID for the follow-up
	 * register/bind POST so the OpenID itself never round-trips through the
	 * client (it cannot be forged). In-memory with a 10 minute TTL.
	 */
	private qqTickets = new Map<string, QqTicket>();

	constructor(
		@Inject(DI.config)
		private config: Config,

		@Inject(DI.meta)
		private meta: MiMeta,

		@Inject(DI.usersRepository)
		private usersRepository: UsersRepository,

		@Inject(DI.userProfilesRepository)
		private userProfilesRepository: UserProfilesRepository,

		@Inject(DI.signinsRepository)
		private signinsRepository: SigninsRepository,

		private loggerService: LoggerService,
		private idService: IdService,
		private rateLimiterService: RateLimiterService,
		private signinService: SigninService,
		private signupService: SignupService,
		private qqOAuthService: QqOAuthService,
		private userEntityService: UserEntityService,
		private driveService: DriveService,
		private driveFileEntityService: DriveFileEntityService,
	) {
		this.logger = this.loggerService.getLogger('qq-signin');
	}

	/**
	 * Native-app flow marker: the /api/qq/auth?client=app request sets a
	 * short-lived qq_client_flag cookie which survives the QQ OAuth round
	 * trip so the callback knows to redirect the token into the app's
	 * verified App Links deep link instead of the webui.
	 */
	private isAppClient(request: FastifyRequest): boolean {
		return /(?:^|;s*)qq_client_flag=app(?:s*;|$)/.test(request.headers.cookie ?? '');
	}

	/**
	 * GET /api/qq/auth
	 * Initiates QQ OAuth login flow.
	 * Rate limited, generates state, redirects to QQ authorization page.
	 */
	@bindThis
	public async auth(
		request: FastifyRequest<{ Querystring: { redirect?: string; client?: string } }>,
		reply: FastifyReply,
	) {
		// Check if QQ login is configured
		if (!this.qqOAuthService.isConfigured()) {
			this.logger.warn('QQ login attempted but not configured');
			return this.redirectWithError(reply, 'QQ login is not available');
		}

		// Rate limit
		if (this.config.enableIpRateLimit) {
			const rateLimit = await this.rateLimiterService.limit(
				{ key: 'qq-auth', duration: 60 * 60 * 1000, max: 20, minInterval: 3000 },
				getIpHash(request.ip),
			);
			if (rateLimit != null) {
				return this.redirectWithError(reply, 'Too many requests. Please try again later.');
			}
		}

		const redirectUri = `${this.config.url}/api/qq/callback`;
		const { url, state } = this.qqOAuthService.getAuthorizationUrl(redirectUri);

		// Native app clients request ?client=app; the flag rides a short-lived
		// cookie so the callback can redirect the token back to the app via a
		// verified App Links deep link (https://host/qq-callback?token=...).
		// 10 minutes covers slow QQ authorizations.
		if (request.query.client === 'app') {
			reply.header('Set-Cookie', 'qq_client_flag=app; Path=/; Max-Age=600; SameSite=Lax');
		}

		this.logger.info(`Redirecting to QQ authorization page, state: ${state}`);
		reply.code(302).redirect(url);
	}

	/**
	 * GET /api/qq/callback
	 * Handles QQ OAuth callback.
	 * - Validates state
	 * - Exchanges code for token/openid/userinfo
	 * - Finds existing binding or hands a ticket to the /qq-signin page
	 * - Redirects: app flow -> /qq-callback deep link, web -> main site
	 */
	@bindThis
	public async callback(
		request: FastifyRequest<{ Querystring: { code?: string; state?: string } }>,
		reply: FastifyReply,
	) {
		reply.header('Cache-Control', 'no-store');

		// POST requests come from the /qq-signin webui page (choice/register/
		// binding). State validation is skipped — the page was only reachable
		// after a successful GET callback that validated state/code and
		// resolved the OpenID into a one-time ticket.
		if (request.method === 'POST') {
			const body = request.body as any;
			const action = body?.action;
			const formTicket: string | undefined = body?.ticket;

			if (!formTicket) {
				this.logger.warn('QQ callback POST missing ticket');
				return this.redirectWithError(reply, 'Invalid request: missing ticket');
			}

			if (action === 'register') {
				return this.handleRegistration(request, reply, formTicket);
			} else if (action === 'bind') {
				return this.handleBinding(request, reply, formTicket);
			}

			this.logger.warn(`QQ callback POST unknown action: ${action}`);
			return this.redirectWithError(reply, 'Invalid request: unknown action');
		}

		// GET: OAuth redirect callback from Tencent
		const { code, state } = request.query;

		// Validate state parameter (HMAC-signed, no server-side cache needed)
		if (!state) {
			this.logger.warn('QQ callback missing state parameter');
			return this.redirectWithError(reply, 'Invalid request: missing state');
		}

		if (!this.qqOAuthService.verifyState(state)) {
			this.logger.warn(`QQ callback with invalid state: ${state}`);
			return this.redirectWithError(reply, 'Invalid request: state expired or invalid');
		}

		// Validate code parameter
		if (!code || typeof code !== 'string') {
			this.logger.warn('QQ callback missing code parameter');
			return this.redirectWithError(reply, 'Invalid request: missing authorization code');
		}

		try {
			// Step 1: Exchange code for access token
			const redirectUri = `${this.config.url}/api/qq/callback`;
			const accessToken = await this.qqOAuthService.exchangeCode(code, redirectUri);

			// Step 2: Get OpenID (+ cross-app UnionID when the developer group
			// grants it; used to auto-link web and native bindings).
			const { openid: openId, unionid } = await this.qqOAuthService.getOpenIdWithUnionId(accessToken);

			// Step 3: Look up existing binding
			const existingProfile = await this.userProfilesRepository.findOneBy({ qqOpenId: openId });

			if (existingProfile) {
				// Already bound — sign in directly
				const user = await this.usersRepository.findOneBy({ id: existingProfile.userId }) as MiLocalUser;
				if (!user || user.isSuspended) {
					return this.redirectWithError(reply, 'Account is suspended or not found');
				}

				this.logger.info(`QQ login: existing user ${user.username} (${user.id})`);
				const signinResult = await this.signinService.signin(request, reply, user);

				reply.header('Set-Cookie', `qq_temp_token=${signinResult.i!}; Path=/; Max-Age=120; SameSite=Lax`);
				reply.header('Set-Cookie', `qq_temp_id=${user.id}; Path=/; Max-Age=120; SameSite=Lax`);
				return this.finishQqLogin(reply, user.id, signinResult.i!, this.isAppClient(request));
			}

			// Step 4: Not yet bound — get QQ user info and hand a one-time
			// ticket to the webui-styled /qq-signin page (register or bind).
			const qqUserInfo = await this.qqOAuthService.getUserInfo(accessToken, openId);
			const ticket = this.createQqTicket(openId, unionid, qqUserInfo);
			this.logger.info(`QQ callback: unbound OpenID, redirecting to /qq-signin`);
			const nickname = encodeURIComponent(qqUserInfo.nickname);
			const avatar = encodeURIComponent(qqUserInfo.figureurl_2 ?? '');
			reply.code(302).redirect(`${this.config.url}/qq-signin?ticket=${encodeURIComponent(ticket)}&nickname=${nickname}&avatar=${avatar}`);
		} catch (err) {
			this.logger.error('QQ callback error', { error: err });
			return this.redirectWithError(reply, `Login failed: ${err instanceof Error ? err.message : 'Unknown error'}`);
		}
	}

	/**
	 * POST /api/qq/callback (action=register) — handle username submission for
	 * new account registration (ticket-based).
	 */
	@bindThis
	private async handleRegistration(
		request: FastifyRequest,
		reply: FastifyReply,
		ticketId: string,
	) {
		const body = request.body as any;
		const ticket = this.consumeQqTicket(ticketId);
		if (ticket == null) {
			return this.redirectWithError(reply, 'This QQ login session has expired. Please try again.');
		}

		const username = body?.username as string | undefined;
		const useQQProfile = body?.useQQProfile as string | undefined; // "on" or undefined

		if (!username) {
			return this.redirectToQqSignin(reply, ticketId, ticket, 'Please choose a username.', '');
		}

		// Validate username format
		if (!username.match(/^[a-zA-Z0-9_]{1,20}$/)) {
			return this.redirectToQqSignin(reply, ticketId, ticket, 'Invalid username. Use 1-20 alphanumeric characters or underscore.', username);
		}

		// Check if username is taken
		const existingUser = await this.usersRepository.findOneBy({
			usernameLower: username.toLowerCase(),
			host: IsNull(),
		});
		if (existingUser) {
			return this.redirectToQqSignin(reply, ticketId, ticket, 'Username is already taken. Please choose another.', username);
		}

		try {
			// Check if phone verification required for QQ registration
			if (this.meta.phoneRequiredForSignup) {
				return this.redirectWithError(reply, 'QQ registration requires phone verification. Please use the regular signup form.');
			}

			// Create new account (passwordHash: null means no password — token-only login)
			const { account } = await this.signupService.signup({
				username,
				passwordHash: null,
			});
			// Bind QQ OpenID (+ UnionID for cross-app auto-link)
			await this.userProfilesRepository.update({ userId: account.id }, {
				qqOpenId: ticket.openId,
				qqUnionId: ticket.unionId,
			});
			// Auto-populate name and avatar from QQ profile (if user consented)
			if (useQQProfile === 'on' && ticket.nickname) {
				const userUpdates: Record<string, unknown> = {};
				// Set display name (truncate to 50 chars per nameSchema)
				userUpdates.name = ticket.nickname.slice(0, 50);
				// Download avatar into Drive and set avatarId/avatarUrl/avatarBlurhash
				if (ticket.avatarUrl) {
					try {
						const avatarFile = await this.driveService.uploadFromUrl({
							url: ticket.avatarUrl,
							user: account as MiLocalUser,
						});
						userUpdates.avatarId = avatarFile.id;
						userUpdates.avatarUrl = this.driveFileEntityService.getPublicUrl(avatarFile, 'avatar');
						userUpdates.avatarBlurhash = avatarFile.blurhash;
					} catch (err) {
						// Non-fatal: avatar download failed, account is already created.
						this.logger.warn(`QQ avatar download failed for user ${account.id}: ${err}`);
					}
				}
				await this.usersRepository.update({ id: account.id }, userUpdates);
			}
			this.logger.info(`QQ login: created new user ${username} (${account.id}) with QQ OpenID`);
			this.dropQqTicket(ticketId);

			const user = account as MiLocalUser;
			const signinResult = await this.signinService.signin(request, reply, user);

			reply.header('Set-Cookie', `qq_temp_token=${signinResult.i!}; Path=/; Max-Age=120; SameSite=Lax`);
			reply.header('Set-Cookie', `qq_temp_id=${user.id}; Path=/; Max-Age=120; SameSite=Lax`);
			return this.finishQqLogin(reply, user.id, signinResult.i!, this.isAppClient(request));
		} catch (err) {
			this.logger.error('QQ registration failed', { error: err });
			return this.redirectToQqSignin(reply, ticketId, ticket, `Registration failed: ${err instanceof Error ? err.message : 'Unknown error'}`, username);
		}
	}

	/**
	 * POST /api/qq/callback (action=bind) — handle binding QQ to existing account
	 */
	@bindThis
	private async handleBinding(
		request: FastifyRequest,
		reply: FastifyReply,
		ticketId: string,
	): Promise<void> {
		const body = request.body as any;
		const ticket = this.consumeQqTicket(ticketId);
		if (ticket == null) {
			return this.redirectWithError(reply, 'This QQ login session has expired. Please try again.');
		}

		const username = body?.username;
		const password = body?.password;

		// Show form if credentials missing
		if (!username || !password) {
			return this.redirectToQqSignin(reply, ticketId, ticket, 'Please provide username and password', username ?? '');
		}

		try {
			// Find user
			const user = await this.usersRepository.findOneBy({
				usernameLower: username.toLowerCase(),
				host: IsNull(),
			}) as MiLocalUser | null;

			if (!user || user.isSuspended) {
				return this.redirectToQqSignin(reply, ticketId, ticket, 'Invalid username or account suspended', username);
			}

			// Verify password
			const profile = await this.userProfilesRepository.findOneByOrFail({ userId: user.id });
			if (!profile.password) {
				return this.redirectToQqSignin(reply, ticketId, ticket, 'This account does not use password login', username);
			}

			const passwordMatches = await bcrypt.compare(password, profile.password);
			if (!passwordMatches) {
				return this.redirectToQqSignin(reply, ticketId, ticket, 'Incorrect password', username);
			}

			// Check duplicate binding (both the OpenID and the cross-app UnionID)
			const existingBinding = await this.userProfilesRepository.findOneBy({ qqOpenId: ticket.openId });
			if (existingBinding) {
				return this.redirectWithError(reply, 'This QQ account is already bound to another user');
			}
			if (ticket.unionId) {
				const existingUnion = await this.userProfilesRepository.findOneBy({ qqUnionId: ticket.unionId });
				if (existingUnion) {
					return this.redirectWithError(reply, 'This QQ account is already bound to another user');
				}
			}

			// Bind QQ to user (OpenID + UnionID)
			await this.userProfilesRepository.update({ userId: user.id }, { qqOpenId: ticket.openId, qqUnionId: ticket.unionId });

			this.logger.info(`QQ ${ticket.openId} bound to user ${username} (${user.id})`);
			this.dropQqTicket(ticketId);

			// Sign in
			const signinResult = await this.signinService.signin(request, reply, user);

			reply.header('Set-Cookie', `qq_temp_token=${signinResult.i!}; Path=/; Max-Age=120; SameSite=Lax`);
			reply.header('Set-Cookie', `qq_temp_id=${user.id}; Path=/; Max-Age=120; SameSite=Lax`);
			return this.finishQqLogin(reply, user.id, signinResult.i!, this.isAppClient(request));
		} catch (err) {
			this.logger.error('QQ binding failed', { error: err });
			return this.redirectToQqSignin(reply, ticketId, ticket, `Binding failed: ${err instanceof Error ? err.message : 'Unknown error'}`, username);
		}
	}

	/**
	 * POST /api/qq/sso — native-app SSO: the app already holds a QQ access
	 * token + OpenID from the mobile SDK; exchange them for a Misskey account.
	 */
	@bindThis
	public async sso(
		request: FastifyRequest<{ Body: {
			openId?: string;
			accessToken?: string;
			action?: string;
			username?: string;
			password?: string;
			useQQProfile?: boolean;
		} }>,
		reply: FastifyReply,
	) {
		const body = request.body;
		const openId = body.openId;
		const accessToken = body.accessToken;

		if (!openId || !accessToken) {
			return this.ssoError(reply, 400, 'MISSING_CREDENTIALS', 'Missing OpenID or access token');
		}
		if (!this.meta.enableQqLogin) {
			return this.ssoError(reply, 503, 'QQ_LOGIN_DISABLED', 'QQ login is not available');
		}
		if (!this.meta.enableQqSso || !this.meta.qqSsoAppId || !this.meta.qqSsoAppKey) {
			return this.ssoError(reply, 403, 'QQ_SSO_NOT_CONFIGURED', 'QQ native SSO is not configured');
		}
		if (this.config.enableIpRateLimit) {
			const rateLimit = await this.rateLimiterService.limit(
				{ key: 'qq-sso', duration: 60 * 60 * 1000, max: 30, minInterval: 500 },
				getIpHash(request.ip),
			);
			if (rateLimit != null) {
				return this.ssoError(reply, 429, 'RATE_LIMIT_EXCEEDED', 'Too many QQ SSO requests');
			}
		}

		try {
			// The access token belongs to the mobile app id; validate it resolves
			// to the same OpenID the client presented. The UnionID lets the same
			// QQ user be recognised across web and native app ids.
			const { openid: tokenOpenId, unionid } = await this.qqOAuthService.getOpenIdWithUnionId(accessToken);
			if (tokenOpenId !== openId) {
				return this.ssoError(reply, 403, 'QQ_CREDENTIALS_INVALID', 'Invalid QQ credentials');
			}

			// 1) direct native binding, 2) cross-app UnionID match (web binding)
			let existingProfile = await this.userProfilesRepository.findOneBy({ qqSsoOpenId: openId });
			if (existingProfile == null && unionid) {
				existingProfile = await this.userProfilesRepository.findOneBy({ qqUnionId: unionid });
			}
			if (existingProfile) {
				const user = await this.usersRepository.findOneBy({ id: existingProfile.userId }) as MiLocalUser;
				if (!user || user.isSuspended) {
					return this.ssoError(reply, 403, 'ACCOUNT_UNAVAILABLE', 'Account is suspended or not found');
				}
				const signinResult = await this.signinService.signin(request, reply, user);
				const packed = await this.userEntityService.pack(user, user, { schema: 'MeDetailed' });
				return { status: 'ok', token: signinResult.i, user: packed };
			}

			const qqUserInfo = await this.qqOAuthService.getUserInfoForAppId(accessToken, openId, this.meta.qqSsoAppId);
			const action = body.action;

			if (action === 'register') {
				if (!this.meta.qqAllowSignup) {
					return this.ssoError(reply, 403, 'QQ_SIGNUP_DISABLED', 'QQ signup is disabled');
				}
				if (this.meta.phoneRequiredForSignup) {
					return this.ssoError(reply, 403, 'QQ_PHONE_REQUIRED', 'QQ registration requires phone verification');
				}
				const username = body.username;
				if (!username || !username.match(/^[a-zA-Z0-9_]{1,20}$/)) {
					return this.ssoError(reply, 400, 'INVALID_USERNAME', 'Invalid username');
				}
				const existingUser = await this.usersRepository.findOneBy({ usernameLower: username.toLowerCase(), host: IsNull() });
				if (existingUser) {
					return this.ssoError(reply, 409, 'USERNAME_TAKEN', 'Username is already taken');
				}
				const { account } = await this.signupService.signup({ username, passwordHash: null });
				await this.userProfilesRepository.update({ userId: account.id }, { qqSsoOpenId: openId, qqUnionId: unionid });
				if (body.useQQProfile === true && qqUserInfo.nickname) {
					const userUpdates: Record<string, unknown> = { name: qqUserInfo.nickname.slice(0, 50) };
					if (qqUserInfo.figureurl_2) {
						try {
							const avatarFile = await this.driveService.uploadFromUrl({ url: qqUserInfo.figureurl_2, user: account as MiLocalUser });
							userUpdates.avatarId = avatarFile.id;
							userUpdates.avatarUrl = this.driveFileEntityService.getPublicUrl(avatarFile, 'avatar');
							userUpdates.avatarBlurhash = avatarFile.blurhash;
						} catch (err) {
							this.logger.warn(`QQ avatar download failed for user ${account.id}: ${err}`);
						}
					}
					await this.usersRepository.update({ id: account.id }, userUpdates);
				}
				const user = account as MiLocalUser;
				const signinResult = await this.signinService.signin(request, reply, user);
				const packed = await this.userEntityService.pack(user, user, { schema: 'MeDetailed' });
				return { status: 'ok', token: signinResult.i, user: packed };
			}

			if (action === 'bind') {
				if (!this.meta.qqAllowBind) {
					return this.ssoError(reply, 403, 'QQ_BIND_DISABLED', 'QQ binding is disabled');
				}
				const username = body.username;
				const password = body.password;
				if (!username || !password) {
					return this.ssoError(reply, 400, 'MISSING_CREDENTIALS', 'Username and password required');
				}
				const user = await this.usersRepository.findOneBy({ usernameLower: username.toLowerCase(), host: IsNull() }) as MiLocalUser | null;
				if (!user || user.isSuspended) {
					return this.ssoError(reply, 403, 'ACCOUNT_UNAVAILABLE', 'Invalid username or account suspended');
				}
				const profile = await this.userProfilesRepository.findOneByOrFail({ userId: user.id });
				if (!profile.password) {
					return this.ssoError(reply, 400, 'PASSWORD_LOGIN_UNAVAILABLE', 'This account does not use password login');
				}
				if (!await bcrypt.compare(password, profile.password)) {
					return this.ssoError(reply, 403, 'INCORRECT_PASSWORD', 'Incorrect password');
				}
				if (await this.userProfilesRepository.findOneBy({ qqSsoOpenId: openId })) {
					return this.ssoError(reply, 409, 'QQ_SSO_ALREADY_BOUND', 'This QQ account is already bound to another user');
				}
				if (unionid && await this.userProfilesRepository.findOneBy({ qqUnionId: unionid })) {
					return this.ssoError(reply, 409, 'QQ_SSO_ALREADY_BOUND', 'This QQ account is already bound to another user');
				}
				await this.userProfilesRepository.update({ userId: user.id }, { qqSsoOpenId: openId, qqUnionId: unionid });
				const signinResult = await this.signinService.signin(request, reply, user);
				const packed = await this.userEntityService.pack(user, user, { schema: 'MeDetailed' });
				return { status: 'ok', token: signinResult.i, user: packed };
			}

			// Unbound and no action: tell the app which actions are allowed.
			return { status: 'unbound', nickname: qqUserInfo.nickname, avatar: qqUserInfo.figureurl_2 ?? '', allowSignup: this.meta.qqAllowSignup, allowBind: this.meta.qqAllowBind };
		} catch (err) {
			this.logger.error('QQ SSO upstream error', { error: err instanceof Error ? err.name : 'UnknownError' });
			return this.ssoError(reply, 502, 'QQ_UPSTREAM_ERROR', 'QQ service request failed');
		}
	}

	private ssoError(reply: FastifyReply, statusCode: number, code: string, message: string) {
		return reply.code(statusCode).send({ status: 'error', code, message });
	}

	/**
	 * Final redirect after a successful QQ login, split by client:
	 * - App flow: a custom-scheme deep link (`captraw://qq-callback?...`)
	 *   the app declares itself, so sideloaded installs work without any
	 *   App Links verification (no manual "open by default" step).
	 * - Web flow: straight to the main site; the webui picks the token up
	 *   from the qq_temp_token / qq_temp_id cookies (utility/qq-login.ts).
	 */
	private finishQqLogin(reply: FastifyReply, userId: string, token: string, appClient: boolean): void {
		const origin = this.config.url;
		if (appClient) {
			reply.code(302).redirect(`captraw://qq-callback?token=${encodeURIComponent(token)}&id=${encodeURIComponent(userId)}`);
		} else {
			reply.code(302).redirect(`${origin}/`);
		}
	}

	private createQqTicket(openId: string, unionId: string | null, qqUserInfo: { nickname: string; figureurl: string; figureurl_2: string }): string {
		const ticket = secureRndstr(32);
		this.qqTickets.set(ticket, {
			openId,
			unionId,
			nickname: qqUserInfo.nickname,
			avatarUrl: qqUserInfo.figureurl_2 ?? '',
			expiresAt: Date.now() + (1000 * 60 * 10),
		});
		return ticket;
	}

	private consumeQqTicket(ticket: string): QqTicket | null {
		const t = this.qqTickets.get(ticket);
		if (t == null) return null;
		if (t.expiresAt < Date.now()) {
			this.qqTickets.delete(ticket);
			return null;
		}
		return t;
	}

	private dropQqTicket(ticket: string): void {
		this.qqTickets.delete(ticket);
	}

	/** Re-renders the /qq-signin page with an inline error. */
	private redirectToQqSignin(reply: FastifyReply, ticketId: string, ticket: QqTicket, error: string, prefillUsername: string): void {
		const nickname = encodeURIComponent(ticket.nickname);
		const avatar = encodeURIComponent(ticket.avatarUrl);
		const err = encodeURIComponent(error);
		const prefill = encodeURIComponent(prefillUsername);
		reply.code(302).redirect(`${this.config.url}/qq-signin?ticket=${encodeURIComponent(ticketId)}&nickname=${nickname}&avatar=${avatar}&error=${err}&username=${prefill}`);
	}

	/** Redirects to the webui-styled /qq-signin error state. */
	private redirectWithError(reply: FastifyReply, message: string): void {
		reply.code(302).redirect(`${this.config.url}/qq-signin?error=${encodeURIComponent(message)}`);
	}
}
