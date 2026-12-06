/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable } from '@nestjs/common';
import { DataSource, IsNull } from 'typeorm';
import * as bcrypt from 'bcryptjs';
import { DI } from '@/di-symbols.js';
import type { MiMeta, UserProfilesRepository, UsersRepository } from '@/models/_.js';
import type { MiLocalUser } from '@/models/User.js';
import type { Config } from '@/config.js';
import type { QqAuthClient, VerifiedQqIdentity } from '@/models/QqAuthTicket.js';
import { getIpHash } from '@/misc/get-ip-hash.js';
import { bindThis } from '@/decorators.js';
import { FastifyReplyError } from '@/misc/fastify-reply-error.js';
import { RateLimiterService } from '@/server/api/RateLimiterService.js';
import { SigninService } from '@/server/api/SigninService.js';
import { QqOAuthService } from '@/core/QqOAuthService.js';
import { UserEntityService } from '@/core/entities/UserEntityService.js';
import { LoggerService } from '@/core/LoggerService.js';
import type Logger from '@/logger.js';
import { QqIdentityService } from './QqIdentityService.js';
import type { FastifyReply, FastifyRequest } from 'fastify';

@Injectable()
export class QqSigninApiService {
	private logger: Logger;

	constructor(
		@Inject(DI.config) private config: Config,
		@Inject(DI.meta) private meta: MiMeta,
		@Inject(DI.db) private db: DataSource,
		@Inject(DI.usersRepository) private usersRepository: UsersRepository,
		@Inject(DI.userProfilesRepository) private userProfilesRepository: UserProfilesRepository,
		private rateLimiterService: RateLimiterService,
		private signinService: SigninService,
		private qqOAuthService: QqOAuthService,
		private userEntityService: UserEntityService,
		private qqIdentityService: QqIdentityService,
		loggerService: LoggerService,
	) {
		this.logger = loggerService.getLogger('qq-signin');
	}

	private readCookie(request: FastifyRequest, name: string): string | undefined {
		const cookies = request.headers.cookie?.split(';').map(value => value.trim()) ?? [];
		return cookies.find(value => value.startsWith(name + '='))?.slice(name.length + 1);
	}

	private client(request: FastifyRequest): QqAuthClient {
		return this.readCookie(request, 'qq_client_flag') === 'app' ? 'android' : 'web';
	}

	private cookie(reply: FastifyReply, name: string, value: string, maxAge: number, httpOnly = false): void {
		reply.header('Set-Cookie', name + '=' + value + '; Path=/; Max-Age=' + maxAge + '; SameSite=Lax'
			+ (this.config.url.startsWith('https:') ? '; Secure' : '') + (httpOnly ? '; HttpOnly' : ''));
	}

	private async rateLimit(request: FastifyRequest, key: string, max: number): Promise<void> {
		if (!this.config.enableIpRateLimit) return;
		const limited = await this.rateLimiterService.limit({
			key, duration: 60 * 60 * 1000, max, minInterval: 1000,
		}, getIpHash(request.ip));
		if (limited != null) throw new FastifyReplyError(429, 'RATE_LIMIT_EXCEEDED');
	}

	@bindThis
	public async auth(request: FastifyRequest<{ Querystring: { redirect?: string; client?: string } }>, reply: FastifyReply) {
		if (!this.qqOAuthService.isConfigured()) return this.redirectWithError(reply, 'QQ login is not available');
		try {
			await this.rateLimit(request, 'qq-auth', 20);
			const { url, state } = this.qqOAuthService.getAuthorizationUrl(this.config.url + '/api/qq/callback');
			// Bind OAuth state to its initiating browser, including when other cookies already exist.
			this.cookie(reply, 'qq_oauth_state', state, 600, true);
			this.cookie(reply, 'qq_client_flag', request.query.client === 'app' || request.query.client === 'android' ? 'app' : 'web', 600, true);
			return reply.code(302).redirect(url);
		} catch {
			return this.redirectWithError(reply, 'Too many requests. Please try again later.');
		}
	}

	@bindThis
	public async callback(request: FastifyRequest<{ Querystring: { code?: string; state?: string; error?: string } }>, reply: FastifyReply) {
		reply.header('Cache-Control', 'no-store');
		if (!this.qqOAuthService.isConfigured()) return this.redirectWithError(reply, 'QQ login is not available');
		if (request.method === 'POST') {
			const body = request.body as Record<string, unknown>;
			if (typeof body?.ticket !== 'string') return this.redirectWithError(reply, 'QQ_TICKET_INVALID');
			if (body.action === 'bind') return this.bindWeb(request, reply, body.ticket, body);
			if (body.action === 'register') {
				try {
					const ticket = await this.qqIdentityService.read(body.ticket);
					// Old HTML forms must continue through the standard signup form, never a passwordless bypass.
					return this.redirectToSignup(reply, body.ticket, ticket.identity, ticket.client, 'Please complete the standard registration form.');
				} catch (error) {
					return this.redirectWithError(reply, this.errorCode(error));
				}
			}
			return this.redirectWithError(reply, 'Invalid action');
		}
		const { code, state } = request.query;
		if (typeof state !== 'string' || state !== this.readCookie(request, 'qq_oauth_state') || !this.qqOAuthService.verifyState(state)) {
			return this.redirectWithError(reply, 'Invalid request: state expired or invalid');
		}
		this.cookie(reply, 'qq_oauth_state', '', 0, true);
		if (typeof request.query.error === 'string') return this.redirectWithError(reply, 'QQ_AUTHORIZATION_CANCELLED');
		if (typeof code !== 'string' || !code) return this.redirectWithError(reply, 'Missing authorization code');
		try {
			const accessToken = await this.qqOAuthService.exchangeCode(code, this.config.url + '/api/qq/callback');
			const proof = await this.qqOAuthService.getOpenIdWithUnionId(accessToken, this.meta.qqClientId!);
			const identity: VerifiedQqIdentity = {
				channel: 'web', appId: this.meta.qqClientId!, openId: proof.openid,
				unionId: proof.unionid, nickname: '', avatarUrl: '',
			};
			const existing = await this.qqIdentityService.findAndLink(identity);
			if (existing) {
				const user = await this.localUser(existing.userId);
				return this.finishWeb(request, reply, user, this.client(request));
			}
			const info = await this.qqOAuthService.getUserInfo(accessToken, identity.openId);
			identity.nickname = info.nickname;
			identity.avatarUrl = info.figureurl_2 ?? '';
			const client = this.client(request);
			const ticket = await this.qqIdentityService.issue(identity, client);
			return this.redirectToSignup(reply, ticket.ticket, identity, client);
		} catch (error) {
			this.logger.warn('QQ web callback failed: ' + this.errorCode(error));
			return this.redirectWithError(reply, this.errorCode(error));
		}
	}

	private async bindWeb(request: FastifyRequest, reply: FastifyReply, ticketValue: string, body: Record<string, unknown>) {
		let ticket;
		try {
			ticket = await this.qqIdentityService.read(ticketValue);
			await this.rateLimit(request, 'qq-bind', 10);
			const user = await this.passwordUser(body.username, body.password);
			await this.db.transaction(async manager => {
				const locked = await this.qqIdentityService.consume(ticketValue, manager);
				await this.qqIdentityService.attach(locked.identity, user.id, manager);
			});
			return this.finishWeb(request, reply, user, ticket.client);
		} catch (error) {
			if (ticket && this.errorCode(error) !== 'QQ_TICKET_INVALID' && this.errorCode(error) !== 'QQ_TICKET_EXPIRED') {
				return this.redirectToSignup(reply, ticketValue, ticket.identity, ticket.client, this.errorCode(error));
			}
			return this.redirectWithError(reply, this.errorCode(error));
		}
	}

	@bindThis
	public async sso(request: FastifyRequest<{ Body: {
		openId?: string; accessToken?: string; action?: string; username?: string; password?: string; useQQProfile?: boolean;
	} }>, reply: FastifyReply) {
		reply.header('Cache-Control', 'no-store');
		const body = request.body;
		if (!body?.openId || !body.accessToken) return this.ssoError(reply, 400, 'MISSING_CREDENTIALS');
		if (!this.meta.enableQqLogin) return this.ssoError(reply, 503, 'QQ_LOGIN_DISABLED');
		if (!this.meta.enableQqSso || !this.meta.qqSsoAppId || !this.meta.qqSsoAppKey) {
			return this.ssoError(reply, 403, 'QQ_SSO_NOT_CONFIGURED');
		}
		try {
			await this.rateLimit(request, 'qq-sso', 30);
			const proof = await this.qqOAuthService.getOpenIdWithUnionId(body.accessToken, this.meta.qqSsoAppId);
			if (proof.openid !== body.openId) return this.ssoError(reply, 403, 'QQ_CREDENTIALS_INVALID');
			const identity: VerifiedQqIdentity = {
				channel: 'sso', appId: this.meta.qqSsoAppId, openId: proof.openid,
				unionId: proof.unionid, nickname: '', avatarUrl: '',
			};
			if (body.action === 'bind') {
				if (!this.meta.qqAllowBind) return this.ssoError(reply, 403, 'QQ_BIND_DISABLED');
				const user = await this.passwordUser(body.username, body.password);
				await this.db.transaction(manager => this.qqIdentityService.attach(identity, user.id, manager));
				return this.ssoSuccess(request, reply, user);
			}
			const existing = await this.qqIdentityService.findAndLink(identity);
			if (existing) return this.ssoSuccess(request, reply, await this.localUser(existing.userId));
			const info = await this.qqOAuthService.getUserInfoForAppId(body.accessToken, body.openId, this.meta.qqSsoAppId);
			identity.nickname = info.nickname;
			identity.avatarUrl = info.figureurl_2 ?? '';
			const ticket = await this.qqIdentityService.issue(identity, 'android');
			const continuation = { qqTicket: ticket.ticket, ticketExpiresAt: ticket.expiresAt.toISOString() };
			if (body.action === 'register') {
				if (!this.meta.qqAllowSignup) return this.ssoError(reply, 403, 'QQ_SIGNUP_DISABLED');
				return reply.code(409).send({
					status: 'error', code: 'QQ_SIGNUP_CONTINUE_REQUIRED',
					message: 'Please complete the standard registration form or update the app.',
					...continuation,
				});
			}
			return {
				status: 'unbound', nickname: info.nickname, avatar: identity.avatarUrl,
				allowSignup: this.meta.qqAllowSignup, allowBind: this.meta.qqAllowBind, ...continuation,
			};
		} catch (error) {
			this.logger.warn('QQ SSO failed: ' + this.errorCode(error));
			return this.ssoError(reply, error instanceof FastifyReplyError ? error.statusCode : 502, this.errorCode(error));
		}
	}

	private async passwordUser(username: unknown, password: unknown): Promise<MiLocalUser> {
		if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
			throw new FastifyReplyError(400, 'MISSING_CREDENTIALS');
		}
		const user = await this.usersRepository.findOneBy({ usernameLower: username.toLowerCase(), host: IsNull() }) as MiLocalUser | null;
		if (!user || user.isSuspended || user.isDeleted) throw new FastifyReplyError(403, 'ACCOUNT_UNAVAILABLE');
		const profile = await this.userProfilesRepository.findOneByOrFail({ userId: user.id });
		if (!profile.password || !await bcrypt.compare(password, profile.password)) {
			throw new FastifyReplyError(403, 'INCORRECT_PASSWORD');
		}
		// QQ binding intentionally uses password verification without adding MFA.
		return user;
	}

	private async localUser(id: string): Promise<MiLocalUser> {
		const user = await this.usersRepository.findOneBy({ id, host: IsNull() }) as MiLocalUser | null;
		if (!user || user.isSuspended || user.isDeleted) throw new FastifyReplyError(403, 'ACCOUNT_UNAVAILABLE');
		return user;
	}

	private async ssoSuccess(request: FastifyRequest, reply: FastifyReply, user: MiLocalUser) {
		const signin = this.signinService.signin(request, reply, user);
		return { status: 'ok', token: signin.i, user: await this.userEntityService.pack(user, user, { schema: 'MeDetailed' }) };
	}

	private finishWeb(request: FastifyRequest, reply: FastifyReply, user: MiLocalUser, client: QqAuthClient) {
		const signin = this.signinService.signin(request, reply, user);
		this.cookie(reply, 'qq_temp_token', signin.i!, 120);
		this.cookie(reply, 'qq_temp_id', user.id, 120);
		this.cookie(reply, 'qq_client_flag', '', 0, true);
		this.cookie(reply, 'qq_oauth_state', '', 0, true);
		return reply.code(302).redirect(client === 'android'
			? 'captraw://qq-callback?token=' + encodeURIComponent(signin.i!) + '&id=' + encodeURIComponent(user.id)
			: this.config.url + '/');
	}

	private redirectToSignup(reply: FastifyReply, ticket: string, identity: VerifiedQqIdentity, client: QqAuthClient, error?: string) {
		this.cookie(reply, 'qq_client_flag', '', 0, true);
		this.cookie(reply, 'qq_oauth_state', '', 0, true);
		const query = new URLSearchParams({ ticket, nickname: identity.nickname, avatar: identity.avatarUrl, client });
		if (error) query.set('error', error);
		return reply.code(302).redirect(this.config.url + '/qq-signin?' + query.toString());
	}

	private redirectWithError(reply: FastifyReply, error: string) {
		this.cookie(reply, 'qq_client_flag', '', 0, true);
		this.cookie(reply, 'qq_oauth_state', '', 0, true);
		return reply.code(302).redirect(this.config.url + '/qq-signin?error=' + encodeURIComponent(error));
	}

	private errorCode(error: unknown): string {
		if (error instanceof FastifyReplyError) return error.message;
		if ((error as { driverError?: { code?: string } } | null)?.driverError?.code === '23505') return 'QQ_IDENTITY_CONFLICT';
		return 'QQ_UPSTREAM_ERROR';
	}

	private ssoError(reply: FastifyReply, status: number, code: string) {
		return reply.code(status).send({ status: 'error', code, message: code });
	}
}

