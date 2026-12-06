/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { mockDeep } from 'vitest-mock-extended';
import { Ajv } from 'ajv';
import Fastify from 'fastify';
import type { DataSource } from 'typeorm';
import { api, initTestDb, randomString, relativeFetch, signup } from '../utils.js';
import { loadConfig } from '@/config.js';
import { MiUser, localUsernameSchema, passwordSchema } from '@/models/User.js';
import { MiUserProfile } from '@/models/UserProfile.js';
import { MiUserKeypair } from '@/models/UserKeypair.js';
import { MiUsedUsername } from '@/models/UsedUsername.js';
import { MiUserPending } from '@/models/UserPending.js';
import { MiMeta } from '@/models/Meta.js';
import { MiRegistrationTicket } from '@/models/RegistrationTicket.js';
import { MiSignin } from '@/models/Signin.js';
import { miRepository, type MiRepository } from '@/models/_.js';
import type { VerifiedQqIdentity } from '@/models/QqAuthTicket.js';
import { QqIdentityService } from '@/server/api/QqIdentityService.js';
import { SignupFlowService } from '@/server/api/SignupFlowService.js';
import { SignupApiService } from '@/server/api/SignupApiService.js';
import { SigninService } from '@/server/api/SigninService.js';
import { SignupService } from '@/core/SignupService.js';
import { UtilityService } from '@/core/UtilityService.js';
import { IdService } from '@/core/IdService.js';
import { UserEntityService } from '@/core/entities/UserEntityService.js';
import { SigninEntityService } from '@/core/entities/SigninEntityService.js';
import { CaptchaService } from '@/core/CaptchaService.js';
import { EmailService } from '@/core/EmailService.js';
import { HttpRequestService } from '@/core/HttpRequestService.js';
import { SmsService } from '@/core/SmsService.js';
import { UserService } from '@/core/UserService.js';
import { SystemAccountService } from '@/core/SystemAccountService.js';
import { MetaService } from '@/core/MetaService.js';
import UsersChart from '@/core/chart/charts/users.js';
import { DriveService } from '@/core/DriveService.js';
import { DriveFileEntityService } from '@/core/entities/DriveFileEntityService.js';
import { LoggerService } from '@/core/LoggerService.js';
import type Logger from '@/logger.js';
import { NotificationService } from '@/core/NotificationService.js';
import { GlobalEventService } from '@/core/GlobalEventService.js';
import type * as Misskey from 'misskey-js';

interface SignupReply {
	id?: string;
	username?: string;
	token?: string;
	finished?: boolean;
	i?: string;
	error?: { code: string };
}

describe('shared signup HTTP and account transactions', () => {
	const config = loadConfig();
	let db: DataSource;
	let identities: QqIdentityService;
	let admin: Misskey.entities.SignupResponse;

	beforeAll(async () => {
		expect(config.db).toMatchObject({ host: '127.0.0.1', port: 54312, db: 'test-misskey' });
		db = await initTestDb(true);
		identities = new QqIdentityService(db);
		admin = await signup({ username: 'signup_test_admin' });
	});
	beforeEach(async () => {
		const result = await api('admin/update-meta', {
			emailRequiredForSignup: false, enableEmail: false, enableActiveEmailValidation: false,
			disableRegistration: false, phoneRequiredForSignup: false,
			enableHcaptcha: false, enableMcaptcha: false, enableRecaptcha: false, enableTurnstile: false, enableTestcaptcha: false,
			enableQqLogin: true, enableQqSso: true, qqAllowSignup: true, qqAllowBind: true,
		}, admin);
		expect(result.status).toBe(204);
	});
	afterEach(() => vi.unstubAllEnvs());
	afterAll(async () => {
		await db?.destroy();
	});

	function username() {
		return 'reg_' + randomString(undefined, 12);
	}

	async function request(path: string, body: Record<string, unknown>, address?: string) {
		const options = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
		const response = address ? await fetch(address + '/api/' + path, options) : await relativeFetch('api/' + path, options);
		return { status: response.status, body: response.status === 204 ? null : await response.json() as SignupReply };
	}

	async function proof(identity?: VerifiedQqIdentity) {
		const verified: VerifiedQqIdentity = identity ?? {
			channel: 'sso', appId: 'test-only', openId: randomString(), unionId: randomString(),
			nickname: 'Test QQ identity', avatarUrl: '',
		};
		return { ...await identities.issue(verified, 'android'), identity: verified };
	}

	async function counts() {
		return {
			users: await db.getRepository(MiUser).count(),
			profiles: await db.getRepository(MiUserProfile).count(),
			keys: await db.getRepository(MiUserKeypair).count(),
			usedNames: await db.getRepository(MiUsedUsername).count(),
		};
	}

	function oneAccountMore(before: Awaited<ReturnType<typeof counts>>) {
		return Object.fromEntries(Object.entries(before).map(([key, value]) => [key, value + 1]));
	}

	/** Recreate the registration worker using real account/identity/database services.
	 * Notification delivery, Drive and chart boundaries are offline doubles, never Tencent/SMTP. */
	async function freshWorker() {
		const meta = await db.getRepository(MiMeta).findOneByOrFail({});
		const ids = new IdService(config);
		const userEntity: UserEntityService = mockDeep<UserEntityService>();
		const validator = new Ajv();
		userEntity.validateLocalUsername = validator.compile<string>(localUsernameSchema);
		userEntity.validatePassword = validator.compile<string>(passwordSchema);
		const emails = mockDeep<EmailService>();
		const logger = mockDeep<LoggerService>();
		logger.getLogger.mockReturnValue(mockDeep<Logger>());
		const accounts = new SignupService(db, meta, db.getRepository(MiUser).extend(miRepository as MiRepository<MiUser>),
			db.getRepository(MiUsedUsername).extend(miRepository as MiRepository<MiUsedUsername>), new UtilityService(config, meta),
			mockDeep<UserService>(), userEntity, ids, mockDeep<SystemAccountService>(), mockDeep<MetaService>(), mockDeep<UsersChart>());
		const flow = new SignupFlowService(db, meta, config, accounts, new CaptchaService(mockDeep<HttpRequestService>(), mockDeep<MetaService>(), logger), emails,
			mockDeep<SmsService>(), ids, new QqIdentityService(db), mockDeep<DriveService>(), mockDeep<DriveFileEntityService>(), logger);
		const signin = new SigninService(db.getRepository(MiSignin).extend(miRepository as MiRepository<MiSignin>), db.getRepository(MiUserProfile).extend(miRepository as MiRepository<MiUserProfile>),
			mockDeep<SigninEntityService>(), emails, mockDeep<NotificationService>(), ids, mockDeep<GlobalEventService>());
		return { meta, accounts, flow, controller: new SignupApiService(flow, userEntity, signin) };
	}

	test.each(['rules', 'password', 'email'] as const)('ordinary and QQ registration reject the same missing %s requirement', async requirement => {
		if (requirement === 'email') await api('admin/update-meta', { emailRequiredForSignup: true }, admin);
		const before = await counts();
		const ticket = await proof();
		for (const qqTicket of [undefined, ticket.ticket]) {
			const input = { username: username(), password: 'valid-password', acceptedRules: true, qqTicket };
			if (requirement === 'rules') input.acceptedRules = false;
			if (requirement === 'password') input.password = '';
			const response = await request('signup', input);
			expect(response.status).toBe(400);
			expect(response.body?.error?.code).toBe({
				rules: 'RULES_ACCEPTANCE_REQUIRED', password: 'INVALID_PASSWORD', email: 'EMAIL_REQUIRED',
			}[requirement]);
		}
		expect(await counts()).toEqual(before);
		expect(await identities.read(ticket.ticket)).toBeDefined();
	});

	test.each([false, true])('immediate registration returns a token and the password signs in (QQ=%s)', async withQq => {
		const name = username();
		const ticket = withQq ? await proof() : null;
		const before = await counts();
		const response = await request('signup', {
			username: name, password: 'real-password', acceptedRules: true, qqTicket: ticket?.ticket, client: 'android',
		});
		expect(response.status).toBe(200);
		expect(response.body).toMatchObject({ username: name, token: expect.any(String) });
		const account = await db.getRepository(MiUser).findOneByOrFail({ username: name });
		expect(response.body?.token).toBe(account.token);
		expect(await counts()).toEqual(oneAccountMore(before));
		if (ticket) {
			const profile = await db.getRepository(MiUserProfile).findOneByOrFail({ userId: account.id });
			expect(profile.qqSsoOpenId).toBe(ticket.identity.openId);
			expect(profile.qqUnionId).toBe(ticket.identity.unionId);
			await expect(identities.read(ticket.ticket)).rejects.toThrow('QQ_TICKET_INVALID');
		}
		const login = await request('signin-flow', { username: name, password: 'real-password' });
		expect(login.status).toBe(200);
		expect(login.body).toMatchObject({ finished: true, id: account.id, i: account.token });
	});

	test('email pending creates no account and a recreated HTTP worker completes it only once', async () => {
		await api('admin/update-meta', { emailRequiredForSignup: true }, admin);
		const name = username();
		const ticket = await proof();
		const before = await counts();
		const response = await request('signup', {
			username: name, password: 'email-password', emailAddress: name + '@example.test',
			acceptedRules: true, qqTicket: ticket.ticket, client: 'android',
		});
		expect(response.status).toBe(204);
		expect(response.body).toBeNull();
		expect(await counts()).toEqual(before);
		const pending = await db.getRepository(MiUserPending).findOneByOrFail({ username: name });
		expect(pending.qqIdentity?.channel).toBe('sso');
		expect(pending.signupClient).toBe('android');
		await expect(identities.read(ticket.ticket)).rejects.toThrow('QQ_TICKET_INVALID');

		// /env-reset would drop the E2E schema; recreating a worker here preserves durable pending state.
		const worker = await freshWorker();
		const restartedHttp = Fastify();
		restartedHttp.post<{ Body: { code: string } }>('/api/signup-pending',
			(req, reply) => worker.controller.signupPending(req, reply));
		const address = await restartedHttp.listen({ host: '127.0.0.1', port: 0 });
		try {
			const completed = await request('signup-pending', { code: pending.code }, address);
			expect(completed.status).toBe(200);
			const account = await db.getRepository(MiUser).findOneByOrFail({ username: name });
			expect(completed.body).toMatchObject({ finished: true, id: account.id, i: account.token });
			const profile = await db.getRepository(MiUserProfile).findOneByOrFail({ userId: account.id });
			expect(profile).toMatchObject({
				email: pending.email, emailVerified: true,
				qqSsoOpenId: pending.qqIdentity!.openId, qqUnionId: pending.qqIdentity!.unionId,
			});
			expect(await counts()).toEqual(oneAccountMore(before));
			expect(await db.getRepository(MiUserPending).countBy({ id: pending.id })).toBe(0);
			expect((await request('signup-pending', { code: pending.code }, address)).status).toBe(400);
			expect(await counts()).toEqual(oneAccountMore(before));
			const login = await request('signin-flow', { username: name, password: 'email-password' });
			expect(login.body).toMatchObject({ finished: true, id: account.id, i: account.token });
			await expect.poll(() => db.getRepository(MiSignin).countBy({ userId: account.id })).toBeGreaterThan(0);
		} finally {
			await restartedHttp.close();
		}
	});

	test('two proofs for the same QQ identity create one complete account without an orphan loser', async () => {
		const sharedIdentity: VerifiedQqIdentity = {
			channel: 'sso', appId: 'test-only', openId: randomString(), unionId: randomString(), nickname: '', avatarUrl: '',
		};
		const tickets = await Promise.all([proof(sharedIdentity), proof(sharedIdentity)]);
		const names = [username(), username()];
		const before = await counts();
		const responses = await Promise.all(tickets.map((ticket, index) => request('signup', {
			username: names[index], password: 'shared-identity-password', acceptedRules: true, qqTicket: ticket.ticket,
		})));
		expect(responses.map(response => response.status).sort()).toEqual([200, 409]);
		expect(responses.find(response => response.status === 409)?.body?.error?.code).toBe('QQ_IDENTITY_CONFLICT');
		expect(await counts()).toEqual(oneAccountMore(before));
		const loser = names[responses.findIndex(response => response.status !== 200)];
		expect(await db.getRepository(MiUser).existsBy({ username: loser })).toBe(false);
		expect(await db.getRepository(MiUsedUsername).existsBy({ username: loser })).toBe(false);
		expect(await db.getRepository(MiUserProfile).countBy({ qqUnionId: sharedIdentity.unionId! })).toBe(1);
	});

	test('configured CAPTCHA is enforced for ordinary and QQ registration by the real shared service', async () => {
		// HTTP's NODE_ENV=test intentionally skips CAPTCHA; the existing local test provider needs no network.
		const worker = await freshWorker();
		worker.meta.enableTestcaptcha = true;
		const ticket = await proof();
		const before = await counts();
		vi.stubEnv('NODE_ENV', 'production');
		for (const qqTicket of [undefined, ticket.ticket]) {
			await expect(worker.flow.start({ username: username(), password: 'captcha-password', acceptedRules: true, qqTicket }))
				.rejects.toThrow('CAPTCHA_FAILED');
		}
		expect(await counts()).toEqual(before);
		expect(await identities.read(ticket.ticket)).toBeDefined();
		const accepted = await worker.flow.start({
			username: username(), password: 'captcha-password', acceptedRules: true,
			qqTicket: ticket.ticket, 'testcaptcha-response': 'testcaptcha-passed',
		});
		expect(accepted.pending).toBe(false);
		expect(await counts()).toEqual(oneAccountMore(before));
	});

	test('invitation competition rolls back all losing account rows through the shared service', async () => {
		// Upstream deliberately skips invitations for HTTP NODE_ENV=test. Exercise the same real
		// service against the test DB with the local worker environment set to production.
		const worker = await freshWorker();
		worker.meta.disableRegistration = true;
		const code = randomString();
		await db.getRepository(MiRegistrationTicket).insert({
			id: new IdService(config).gen(), code, expiresAt: null, usedAt: null, pendingUserId: null,
		});
		const names = [username(), username()];
		const before = await counts();
		vi.stubEnv('NODE_ENV', 'production');
		const attempts = await Promise.allSettled(names.map(name => worker.flow.start({
			username: name, password: 'invitation-password', acceptedRules: true, invitationCode: code,
		})));
		expect(attempts.filter(result => result.status === 'fulfilled')).toHaveLength(1);
		expect(attempts.filter(result => result.status === 'rejected')).toHaveLength(1);
		expect(await counts()).toEqual(oneAccountMore(before));
		const loser = names[attempts.findIndex(result => result.status === 'rejected')];
		expect(await db.getRepository(MiUser).existsBy({ username: loser })).toBe(false);
		expect(await db.getRepository(MiUsedUsername).existsBy({ username: loser })).toBe(false);
		expect((await db.getRepository(MiRegistrationTicket).findOneByOrFail({ code })).usedById).toBeTruthy();
	});

	test('beforeCommit failure rolls back user, keypair, profile and used username together', async () => {
		const worker = await freshWorker();
		const name = username();
		const before = await counts();
		let generatedId = '';
		await expect(worker.accounts.signup({ username: name, password: 'rollback-password' }, async (_manager, account) => {
			generatedId = account.id;
			throw new Error('forced-before-commit-failure');
		})).rejects.toThrow('forced-before-commit-failure');
		expect(generatedId).not.toBe('');
		expect(await counts()).toEqual(before);
		expect(await db.getRepository(MiUser).existsBy({ id: generatedId })).toBe(false);
		expect(await db.getRepository(MiUserKeypair).existsBy({ userId: generatedId })).toBe(false);
		expect(await db.getRepository(MiUserProfile).existsBy({ userId: generatedId })).toBe(false);
		expect(await db.getRepository(MiUsedUsername).existsBy({ username: name })).toBe(false);
	});
});

