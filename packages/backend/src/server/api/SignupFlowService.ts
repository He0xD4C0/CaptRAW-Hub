/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { DataSource, type EntityManager } from 'typeorm';
import { DI } from '@/di-symbols.js';
import type { Config } from '@/config.js';
import type { MiMeta } from '@/models/Meta.js';
import { MiRegistrationTicket } from '@/models/RegistrationTicket.js';
import { MiUserPending } from '@/models/UserPending.js';
import { MiUserProfile } from '@/models/UserProfile.js';
import type { MiLocalUser } from '@/models/User.js';
import type { QqAuthClient, VerifiedQqIdentity } from '@/models/QqAuthTicket.js';
import { SignupService } from '@/core/SignupService.js';
import { CaptchaService } from '@/core/CaptchaService.js';
import { EmailService } from '@/core/EmailService.js';
import { SmsService } from '@/core/SmsService.js';
import { IdService } from '@/core/IdService.js';
import { DriveService } from '@/core/DriveService.js';
import { DriveFileEntityService } from '@/core/entities/DriveFileEntityService.js';
import { FastifyReplyError } from '@/misc/fastify-reply-error.js';
import { L_CHARS, secureRndstr } from '@/misc/secure-rndstr.js';
import { MiUser } from '@/models/User.js';
import { LoggerService } from '@/core/LoggerService.js';
import type Logger from '@/logger.js';
import { QqIdentityService } from './QqIdentityService.js';

export const invitationCodeMailTimeoutMs = 30 * 60 * 1000;

export interface SignupInput {
	username: string;
	password: string;
	host?: string;
	invitationCode?: string;
	emailAddress?: string;
	phone?: string;
	phoneVerifyCode?: string;
	acceptedRules?: boolean;
	qqTicket?: string;
	client?: QqAuthClient;
	useQQProfile?: boolean;
	'hcaptcha-response'?: string | null;
	'g-recaptcha-response'?: string | null;
	'turnstile-response'?: string | null;
	'm-captcha-response'?: string | null;
	'testcaptcha-response'?: string | null;
}

@Injectable()
export class SignupFlowService {
	private logger: Logger;

	constructor(
		@Inject(DI.db) private db: DataSource,
		@Inject(DI.meta) private meta: MiMeta,
		@Inject(DI.config) private config: Config,
		private signupService: SignupService,
		private captchaService: CaptchaService,
		private emailService: EmailService,
		private smsService: SmsService,
		private idService: IdService,
		private qqIdentityService: QqIdentityService,
		private driveService: DriveService,
		private driveFileEntityService: DriveFileEntityService,
		loggerService: LoggerService,
	) {
		this.logger = loggerService.getLogger('signup');
	}

	/** Both ordinary and QQ registration enter here, with identical registration requirements. */
	public async start(input: SignupInput) {
		if (!input || typeof input !== 'object') throw new FastifyReplyError(400, 'INVALID_REQUEST');
		if (input.acceptedRules !== true) throw new FastifyReplyError(400, 'RULES_ACCEPTANCE_REQUIRED');
		if (input.client != null && input.client !== 'web' && input.client !== 'android') {
			throw new FastifyReplyError(400, 'INVALID_CLIENT');
		}
		if (typeof input.password !== 'string' || !input.password) throw new FastifyReplyError(400, 'INVALID_PASSWORD');
		await this.signupService.validateSignupInput(input.username, input.password);
		await this.verifyCaptcha(input);
		const host = process.env.NODE_ENV === 'test' ? (input.host ?? null) : null;
		if (this.meta.emailRequiredForSignup) {
			if (typeof input.emailAddress !== 'string') throw new FastifyReplyError(400, 'EMAIL_REQUIRED');
			if (!(await this.emailService.validateEmailForAccount(input.emailAddress)).available) {
				throw new FastifyReplyError(400, 'EMAIL_UNAVAILABLE');
			}
		}
		if (this.meta.phoneRequiredForSignup) {
			if (!input.phone || !this.smsService.validatePhoneFormat(input.phone)) throw new FastifyReplyError(400, 'INVALID_PHONE_FORMAT');
			if (!input.phoneVerifyCode || !await this.smsService.verifyCode(input.phone, input.phoneVerifyCode)) {
				throw new FastifyReplyError(400, 'INVALID_PHONE_VERIFICATION_CODE');
			}
		}
		if (input.qqTicket != null) await this.qqIdentityService.read(input.qqTicket);
		if (this.meta.emailRequiredForSignup) {
			const code = secureRndstr(16, { chars: L_CHARS });
			const password = await bcrypt.hash(input.password, await bcrypt.genSalt(8));
			const pending = await this.db.transaction(async manager => {
				const qq = input.qqTicket != null ? await this.qqIdentityService.consume(input.qqTicket, manager) : null;
				const invitation = await this.claimRegistrationTicket(manager, input.invitationCode);
				if (qq) {
					this.assertQqSignupAllowed(qq.identity);
					await this.qqIdentityService.assertUnbound(qq.identity, manager);
				}
				const row = manager.create(MiUserPending, {
					id: this.idService.gen(), code, username: input.username, email: input.emailAddress!,
					password, phone: this.meta.phoneRequiredForSignup ? input.phone! : null,
					qqIdentity: qq?.identity ?? null,
					qqUseProfile: qq != null && input.useQQProfile === true,
					signupClient: input.client ?? qq?.client ?? 'web',
				});
				await manager.save(row);
				if (invitation) await manager.update(MiRegistrationTicket, { id: invitation.id }, { pendingUserId: row.id });
				return row;
			});
			const link = this.config.url + '/signup-complete/' + code;
			// The pending and its proof are committed before the email can be followed.
			try {
				await this.emailService.sendEmail(pending.email, 'Signup',
					'To complete signup, please click this link:<br><a href="' + link + '">' + link + '</a>',
					'To complete signup, please click this link: ' + link);
			} catch {
				// Retain the pending and claimed invitation. Their normal 30 minute expiry permits a retry.
				throw new FastifyReplyError(503, 'SIGNUP_EMAIL_FAILED');
			}
			return { pending: true as const };
		}
		let identity: VerifiedQqIdentity | null = null;
		const result = await this.signupService.signup({
			username: input.username, password: input.password, host,
		}, async (manager, account) => {
			const qq = input.qqTicket != null ? await this.qqIdentityService.consume(input.qqTicket, manager) : null;
			const invitation = await this.claimRegistrationTicket(manager, input.invitationCode);
			if (qq) {
				this.assertQqSignupAllowed(qq.identity);
				await this.qqIdentityService.attach(qq.identity, account.id, manager);
				identity = qq.identity;
			}
			if (invitation) await manager.update(MiRegistrationTicket, { id: invitation.id }, { usedById: account.id });
			if (this.meta.phoneRequiredForSignup) await manager.update(MiUserProfile, { userId: account.id }, {
				phone: input.phone!, phoneVerified: true,
			});
		});
		if (identity && input.useQQProfile === true) await this.applyQqProfile(result.account as MiLocalUser, identity);
		return { pending: false as const, ...result };
	}

	public async complete(code: string) {
		if (typeof code !== 'string' || !code) throw new FastifyReplyError(400, 'INVALID_PENDING_CODE');
		const pending = await this.db.getRepository(MiUserPending).findOneBy({ code });
		if (!pending) throw new FastifyReplyError(400, 'INVALID_PENDING_CODE');
		this.assertPendingValid(pending);
		const result = await this.signupService.signup({
			username: pending.username, passwordHash: pending.password,
		}, async (manager, account) => {
			// Lock invitations before pending rows in every registration path.
			const invitation = await manager.findOne(MiRegistrationTicket, {
				where: { pendingUserId: pending.id }, lock: { mode: 'pessimistic_write' },
			});
			const locked = await manager.findOne(MiUserPending, {
				where: { id: pending.id, code },
				lock: { mode: 'pessimistic_write' },
			});
			if (!locked) throw new FastifyReplyError(400, 'INVALID_PENDING_CODE');
			this.assertPendingValid(locked);
			if (locked.qqIdentity) await this.qqIdentityService.attach(locked.qqIdentity, account.id, manager);
			await manager.update(MiUserProfile, { userId: account.id }, {
				email: locked.email, emailVerified: true, emailVerifyCode: null,
				phone: locked.phone, phoneVerified: locked.phone != null,
			});
			if (invitation) {
				if (invitation.usedById != null) throw new FastifyReplyError(409, 'INVITATION_ALREADY_USED');
				await manager.update(MiRegistrationTicket, { id: invitation.id }, {
					usedById: account.id, pendingUserId: null,
				});
			}
			await manager.delete(MiUserPending, { id: locked.id });
		});
		if (pending.qqIdentity && pending.qqUseProfile) await this.applyQqProfile(result.account as MiLocalUser, pending.qqIdentity);
		return result;
	}

	private assertPendingValid(pending: MiUserPending): void {
		if (this.idService.parse(pending.id).date.getTime() + invitationCodeMailTimeoutMs <= Date.now()) {
			throw new FastifyReplyError(400, 'EXPIRED');
		}
	}

	private assertQqSignupAllowed(identity: VerifiedQqIdentity): void {
		if (!this.meta.enableQqLogin || (identity.channel === 'sso' && (!this.meta.enableQqSso || !this.meta.qqAllowSignup))) {
			throw new FastifyReplyError(403, 'QQ_SIGNUP_DISABLED');
		}
	}

	private async claimRegistrationTicket(manager: EntityManager, code?: string): Promise<MiRegistrationTicket | null> {
		// Preserve the upstream test-only exemption; production QQ and ordinary registration share this check.
		if (process.env.NODE_ENV === 'test' || !this.meta.disableRegistration) return null;
		if (typeof code !== 'string') throw new FastifyReplyError(400, 'INVITATION_REQUIRED');
		const ticket = await manager.findOne(MiRegistrationTicket, {
			where: { code }, lock: { mode: 'pessimistic_write' },
		});
		if (!ticket || ticket.usedById != null || (ticket.expiresAt && ticket.expiresAt <= new Date())) {
			throw new FastifyReplyError(400, 'INVALID_INVITATION');
		}
		if (ticket.usedAt) {
			if (!this.meta.emailRequiredForSignup
				|| ticket.usedAt.getTime() + invitationCodeMailTimeoutMs > Date.now()) {
				throw new FastifyReplyError(400, 'INVITATION_ALREADY_USED');
			}
			if (ticket.pendingUserId) {
				const pending = await manager.findOne(MiUserPending, {
					where: { id: ticket.pendingUserId }, lock: { mode: 'pessimistic_write' },
				});
				if (pending && this.idService.parse(pending.id).date.getTime() + invitationCodeMailTimeoutMs > Date.now()) {
					throw new FastifyReplyError(400, 'INVITATION_ALREADY_USED');
				}
				if (pending) await manager.delete(MiUserPending, { id: pending.id });
			}
		}
		await manager.update(MiRegistrationTicket, { id: ticket.id }, { usedAt: new Date(), pendingUserId: null });
		return ticket;
	}

	private async verifyCaptcha(input: SignupInput): Promise<void> {
		if (process.env.NODE_ENV === 'test') return;
		try {
			if (this.meta.enableHcaptcha && this.meta.hcaptchaSecretKey) {
				await this.captchaService.verifyHcaptcha(this.meta.hcaptchaSecretKey, input['hcaptcha-response'] ?? undefined);
			}
			if (this.meta.enableMcaptcha && this.meta.mcaptchaSecretKey && this.meta.mcaptchaSitekey && this.meta.mcaptchaInstanceUrl) {
				await this.captchaService.verifyMcaptcha(this.meta.mcaptchaSecretKey, this.meta.mcaptchaSitekey,
					this.meta.mcaptchaInstanceUrl, input['m-captcha-response'] ?? undefined);
			}
			if (this.meta.enableRecaptcha && this.meta.recaptchaSecretKey) {
				await this.captchaService.verifyRecaptcha(this.meta.recaptchaSecretKey, input['g-recaptcha-response'] ?? undefined);
			}
			if (this.meta.enableTurnstile && this.meta.turnstileSecretKey) {
				await this.captchaService.verifyTurnstile(this.meta.turnstileSecretKey, input['turnstile-response'] ?? undefined);
			}
			if (this.meta.enableTestcaptcha) await this.captchaService.verifyTestcaptcha(input['testcaptcha-response'] ?? undefined);
		} catch {
			throw new FastifyReplyError(400, 'CAPTCHA_FAILED');
		}
	}

	private async applyQqProfile(account: MiLocalUser, identity: VerifiedQqIdentity): Promise<void> {
		try {
			const updates: Partial<MiUser> = { name: identity.nickname.slice(0, 50) };
			if (identity.avatarUrl) {
				const file = await this.driveService.uploadFromUrl({ url: identity.avatarUrl, user: account });
				updates.avatarId = file.id;
				updates.avatarUrl = this.driveFileEntityService.getPublicUrl(file, 'avatar');
				updates.avatarBlurhash = file.blurhash;
			}
			await this.db.getRepository(MiUser).update({ id: account.id }, updates);
		} catch {
			this.logger.warn('QQ profile import failed after successful registration');
		}
	}
}

