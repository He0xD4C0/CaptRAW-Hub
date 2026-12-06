/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockDeep } from 'vitest-mock-extended';
import { DataSource, EntityManager } from 'typeorm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import bcrypt from 'bcryptjs';
import type { Config } from '@/config.js';
import type Logger from '@/logger.js';
import type { MiMeta, UserProfilesRepository, UsersRepository } from '@/models/_.js';
import { MiUserProfile } from '@/models/UserProfile.js';
import type { MiLocalUser } from '@/models/User.js';
import { MiQqAuthTicket, type VerifiedQqIdentity } from '@/models/QqAuthTicket.js';
import { QqIdentityService } from '@/server/api/QqIdentityService.js';
import { SignupFlowService, type SignupInput } from '@/server/api/SignupFlowService.js';
import { QqSigninApiService } from '@/server/api/QqSigninApiService.js';
import { SignupService } from '@/core/SignupService.js';
import { CaptchaService } from '@/core/CaptchaService.js';
import { EmailService } from '@/core/EmailService.js';
import { SmsService } from '@/core/SmsService.js';
import { IdService } from '@/core/IdService.js';
import { DriveService } from '@/core/DriveService.js';
import { DriveFileEntityService } from '@/core/entities/DriveFileEntityService.js';
import { LoggerService } from '@/core/LoggerService.js';
import { QqOAuthService } from '@/core/QqOAuthService.js';
import { RateLimiterService } from '@/server/api/RateLimiterService.js';
import { SigninService } from '@/server/api/SigninService.js';
import { UserEntityService } from '@/core/entities/UserEntityService.js';

const identity: VerifiedQqIdentity = {
	channel: 'web', appId: 'web-app', openId: 'web-open', unionId: 'shared-union',
	nickname: 'QQ user', avatarUrl: '',
};

afterEach(() => vi.unstubAllEnvs());

function transactionDb() {
	const db = mockDeep<DataSource>();
	const manager = mockDeep<EntityManager>();
	db.transaction.mockImplementation(async (...args) => {
		const work = args[args.length - 1];
		if (typeof work !== 'function') throw new Error('Missing transaction');
		return work(manager);
	});
	return { db, manager };
}

describe('QQ identity matching and one-use proof', () => {
	it('looks up a native-only account by UnionID and backfills its web OpenID', async () => {
		const { db, manager } = transactionDb();
		const profile = Object.assign(new MiUserProfile({}), {
			userId: 'existing', qqOpenId: null, qqSsoOpenId: 'native-open', qqUnionId: identity.unionId,
		});
		manager.findOneBy.mockImplementation(async (_entity, where) => {
			return 'qqUnionId' in where ? profile : null;
		});
		manager.findOneOrFail.mockResolvedValue(profile);
		const service = new QqIdentityService(db);
		expect(await service.findAndLink(identity)).toEqual(profile);
		expect(manager.update).toHaveBeenCalledWith(MiUserProfile, { userId: 'existing' }, {
			qqOpenId: identity.openId, qqUnionId: identity.unionId,
		});
	});

	it('rejects conflicting direct and UnionID owners instead of selecting either account', async () => {
		const { db, manager } = transactionDb();
		manager.findOneBy.mockImplementation(async (_entity, where) => Object.assign(new MiUserProfile({}), {
			userId: 'qqUnionId' in where ? 'union-owner' : 'openid-owner',
		}));
		await expect(new QqIdentityService(db).findAndLink(identity)).rejects.toThrow('QQ_IDENTITY_CONFLICT');
		expect(manager.update).not.toHaveBeenCalled();
	});

	it('rejects expired tickets before deleting them', async () => {
		const { db, manager } = transactionDb();
		manager.findOne.mockResolvedValue(Object.assign(new MiQqAuthTicket(), {
			hash: 'hash', identity, client: 'web', expiresAt: new Date(Date.now() - 1),
		}));
		await expect(new QqIdentityService(db).consume('a'.repeat(48), manager)).rejects.toThrow('QQ_TICKET_EXPIRED');
		expect(manager.delete).not.toHaveBeenCalled();
	});

	it('locks and deletes a valid ticket only through the supplied transaction manager', async () => {
		const { db, manager } = transactionDb();
		const row = Object.assign(new MiQqAuthTicket(), {
			hash: 'stored-hash', identity, client: 'web', expiresAt: new Date(Date.now() + 60000),
		});
		manager.findOne.mockResolvedValue(row);
		expect(await new QqIdentityService(db).consume('a'.repeat(48), manager)).toEqual(row);
		expect(manager.findOne).toHaveBeenCalledWith(MiQqAuthTicket, expect.objectContaining({
			lock: { mode: 'pessimistic_write' },
		}));
		expect(manager.delete).toHaveBeenCalledWith(MiQqAuthTicket, { hash: row.hash });
	});
});

function loggerFixture() {
	const logger = mockDeep<LoggerService>();
	logger.getLogger.mockReturnValue(mockDeep<Logger>());
	return logger;
}

function signupFixture() {
	const { db, manager } = transactionDb();
	const meta = mockDeep<MiMeta>();
	const signup = mockDeep<SignupService>();
	const captcha = mockDeep<CaptchaService>();
	const qq = mockDeep<QqIdentityService>();
	const flow = new SignupFlowService(db, meta, mockDeep<Config>(), signup, captcha, mockDeep<EmailService>(),
		mockDeep<SmsService>(), mockDeep<IdService>(), qq, mockDeep<DriveService>(), mockDeep<DriveFileEntityService>(), loggerFixture());
	return { flow, db, manager, meta, signup, captcha, qq };
}

describe('shared ordinary and QQ signup requirements', () => {
	it.each([undefined, 'a'.repeat(48)])('requires explicit rules acceptance regardless of QQ proof (%s)', async qqTicket => {
		const { flow, signup, qq } = signupFixture();
		await expect(flow.start({ username: 'alice', password: 'strong', qqTicket })).rejects.toThrow('RULES_ACCEPTANCE_REQUIRED');
		expect(signup.signup).not.toHaveBeenCalled();
		expect(qq.consume).not.toHaveBeenCalled();
	});

	it.each([undefined, 'a'.repeat(48)])('requires a password regardless of QQ proof (%s)', async qqTicket => {
		const { flow, signup, qq } = signupFixture();
		await expect(flow.start({ username: 'alice', password: '', acceptedRules: true, qqTicket })).rejects.toThrow('INVALID_PASSWORD');
		expect(signup.signup).not.toHaveBeenCalled();
		expect(qq.consume).not.toHaveBeenCalled();
	});

	it.each([undefined, 'a'.repeat(48)])('applies the configured CAPTCHA before consuming a QQ ticket (%s)', async qqTicket => {
		vi.stubEnv('NODE_ENV', 'production');
		const { flow, meta, captcha, signup, qq } = signupFixture();
		meta.enableHcaptcha = true;
		meta.hcaptchaSecretKey = 'unit-test-only';
		captcha.verifyHcaptcha.mockRejectedValue(new Error('invalid captcha'));
		const input: SignupInput = { username: 'alice', password: 'strong', acceptedRules: true, qqTicket };
		await expect(flow.start(input)).rejects.toThrow('CAPTCHA_FAILED');
		expect(signup.signup).not.toHaveBeenCalled();
		expect(qq.consume).not.toHaveBeenCalled();
	});
});

function qqApiFixture() {
	const { db, manager } = transactionDb();
	const config = mockDeep<Config>({ url: 'https://example.test', enableIpRateLimit: false });
	const meta = mockDeep<MiMeta>({
		enableQqLogin: true, enableQqSso: true, qqSsoAppId: 'native-app', qqSsoAppKey: 'test-only', qqClientId: 'web-app', qqAllowSignup: true, qqAllowBind: true,
	});
	const users = mockDeep<UsersRepository>();
	const profiles = mockDeep<UserProfilesRepository>();
	const oauth = mockDeep<QqOAuthService>();
	const qq = mockDeep<QqIdentityService>();
	const signin = mockDeep<SigninService>();
	const user = mockDeep<MiLocalUser>({ id: 'existing', token: 'login-token', host: null, isSuspended: false, isDeleted: false });
	users.findOneBy.mockResolvedValue(user);
	signin.signin.mockReturnValue({ finished: true, id: user.id, i: user.token! });
	oauth.isConfigured.mockReturnValue(true);
	oauth.verifyState.mockReturnValue(true);
	oauth.getOpenIdWithUnionId.mockResolvedValue({ openid: identity.openId, unionid: identity.unionId });
	oauth.getUserInfoForAppId.mockResolvedValue({
		nickname: 'QQ user', figureurl: '', figureurl_1: '', figureurl_2: '', figureurl_qq_1: '', figureurl_qq_2: '', gender: '',
	});
	qq.issue.mockResolvedValue({ ticket: 'a'.repeat(48), expiresAt: new Date(Date.now() + 600000) });
	const api = new QqSigninApiService(config, meta, db, users, profiles, mockDeep<RateLimiterService>(), signin,
		oauth, mockDeep<UserEntityService>(), qq, loggerFixture());
	const reply = mockDeep<FastifyReply>();
	reply.code.mockReturnValue(reply);
	return { api, reply, qq, oauth, profiles, signin, manager, user };
}

describe('QQ transport compatibility', () => {
	it('returns the Android callback even when the app marker follows other cookies', async () => {
		const { api, reply, qq } = qqApiFixture();
		qq.findAndLink.mockResolvedValue(Object.assign(new MiUserProfile({}), { userId: 'existing' }));
		const request = mockDeep<FastifyRequest<{ Querystring: { code?: string; state?: string } }>>({
			method: 'GET', query: { code: 'code', state: 'state' },
			headers: { cookie: 'theme=dark; qq_client_flag=app; qq_oauth_state=state' },
		});
		await api.callback(request, reply);
		expect(reply.redirect).toHaveBeenCalledWith('captraw://qq-callback?token=login-token&id=existing');
	});

	it.each([
		{ state: 'invalid-state', code: 'code' },
		{ state: 'state', error: 'access_denied' },
	])('clears both OAuth cookies after an invalid state or authorization cancellation (%j)', async query => {
		const { api, reply, oauth } = qqApiFixture();
		const request = mockDeep<FastifyRequest<{ Querystring: { code?: string; state?: string; error?: string } }>>({
			method: 'GET', query,
			headers: { cookie: 'theme=dark; qq_client_flag=app; qq_oauth_state=state' },
		});
		await api.callback(request, reply);
		expect(reply.header).toHaveBeenCalledWith('Set-Cookie', expect.stringMatching(/^qq_client_flag=;.*Max-Age=0/));
		expect(reply.header).toHaveBeenCalledWith('Set-Cookie', expect.stringMatching(/^qq_oauth_state=;.*Max-Age=0/));
		expect(oauth.exchangeCode).not.toHaveBeenCalled();
	});

	it('returns a continuation for old native register requests and never creates an account', async () => {
		const { api, reply, qq } = qqApiFixture();
		qq.findAndLink.mockResolvedValue(null);
		const request = mockDeep<FastifyRequest<{ Body: {
			openId?: string; accessToken?: string; action?: string; username?: string;
		} }>>({ body: { openId: identity.openId, accessToken: 'qq-token', action: 'register', username: 'new-user' } });
		await api.sso(request, reply);
		expect(reply.code).toHaveBeenCalledWith(409);
		expect(reply.send).toHaveBeenCalledWith(expect.objectContaining({
			status: 'error', code: 'QQ_SIGNUP_CONTINUE_REQUIRED', qqTicket: 'a'.repeat(48),
		}));
		expect(qq.attach).not.toHaveBeenCalled();
	});

	it('keeps explicit password binding available without adding MFA', async () => {
		const { api, reply, qq, profiles, signin } = qqApiFixture();
		profiles.findOneByOrFail.mockResolvedValue(Object.assign(new MiUserProfile({}), {
			password: bcrypt.hashSync('correct-password', 4), twoFactorEnabled: true,
		}));
		const request = mockDeep<FastifyRequest<{ Body: {
			openId?: string; accessToken?: string; action?: string; username?: string; password?: string;
		} }>>({ body: {
			openId: identity.openId, accessToken: 'qq-token', action: 'bind', username: 'existing', password: 'correct-password',
		} });
		const result = await api.sso(request, reply);
		expect(result).toMatchObject({ status: 'ok', token: 'login-token' });
		expect(qq.attach).toHaveBeenCalled();
		expect(signin.signin).toHaveBeenCalled();
	});
});

