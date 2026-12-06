/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createServer, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import * as OTPAuth from 'otpauth';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import type { DataSource } from 'typeorm';
import { createAppToken, initTestDb, relativeFetch, sendEnvUpdateRequest, signup } from '../utils.js';
import { loadConfig } from '@/config.js';
import { MiUserProfile } from '@/models/UserProfile.js';
import type * as Misskey from 'misskey-js';

const managerToken = 'isolated-backup-e2e-service-token-32-characters';
const accountPassword = 'backup-admin-account-password';
const exportPassword = 'independent-export-encryption-password';
const snapshotId = 'a'.repeat(64);
const jobId = randomUUID();
const exportBytes = Buffer.from('isolated encrypted archive first chunk\nsecond chunk\n');
const retentionPolicy = { cleanupEnabled: true, localRetention: 'tiered', localFullDays: 7, localDailyDays: 30, localMonthlyMonths: 12, failedCheckpointDays: 14 };
const settings = { enabled: true, intervalMinutes: 15, cleanupEnabled: true, localRetention: 'tiered', localFullDays: 7, localDailyDays: 30, localMonthlyMonths: 12, failedCheckpointDays: 14, remoteRetention: 'keep-all', remoteDays: 30 };
const remote = { endpoint: 'https://test.invalid', bucket: 'backup', region: 'auto', prefix: '', accessKey: 'test-key', secretKey: 'test-secret', encryptionPassword: exportPassword };
const routes = [
	{ name: 'status', data: {}, path: '/v1/status', sensitive: false },
	{ name: 'history', data: {}, path: '/v1/history', sensitive: false },
	{ name: 'run', data: {}, path: '/v1/jobs', sensitive: false },
	{ name: 'check', data: { snapshotId, repository: 'local' }, path: '/v1/jobs', sensitive: false },
	{ name: 'settings', data: settings, path: '/v1/settings', sensitive: true },
	{ name: 'retention-preview', data: retentionPolicy, path: '/v1/retention-preview', sensitive: false },
	{ name: 'cleanup', data: { confirmation: 'DELETE_EXPIRED' }, path: '/v1/jobs', sensitive: true },
	{ name: 'remote-settings', data: remote, path: '/v1/remote-settings', sensitive: true },
	{ name: 'media-settings', data: { endpoint: remote.endpoint, bucket: 'media', prefix: '', accessKey: remote.accessKey, secretKey: remote.secretKey, confirmation: 'READ_ONLY_SOURCE' }, path: '/v1/media-settings', sensitive: true },
	{ name: 'export', data: { snapshotId, encryptionPassword: exportPassword }, path: '/v1/jobs', sensitive: true },
	{ name: 'restore-rehearsal', data: { snapshotId, confirmation: 'REHEARSAL' }, path: '/v1/jobs', sensitive: true },
	{ name: 'download-ticket', data: { jobId }, path: '/v1/history', sensitive: true },
] as const;

interface Reply {
	status: number;
	body: { error?: { code: string; info?: { reason: string } }; url?: string; [key: string]: unknown };
}
interface ManagerRequest {
	method: string | undefined;
	path: string | undefined;
	authorization: string | undefined;
	actor: string | undefined;
	body: Record<string, unknown>;
}

// Run this suite with a command-scoped compiled test configuration containing
// backupManager={url:'http://127.0.0.1:4310',token:managerToken}. Restore that file
// in a finally block after Vitest exits. Other suites never inherit this fixture.
const fixture = loadConfig().backupManager;
describe.runIf(fixture?.url === 'http://127.0.0.1:4310' && fixture.token === managerToken)('backup administration HTTP permissions and one-use exports', () => {
	let server: Server | undefined;
	let db: DataSource | undefined;
	let admin: Misskey.entities.SignupResponse;
	let ordinary: Misskey.entities.SignupResponse;
	let thirdPartyToken: string;
	const requests: ManagerRequest[] = [];
	let gateExport = false;
	let finishExport: (() => void) | undefined;
	const forwarded: Record<string, { method: string; body: Record<string, unknown> }> = {
		status: { method: 'GET', body: {} }, history: { method: 'GET', body: {} },
		run: { method: 'POST', body: { kind: 'backup' } },
		check: { method: 'POST', body: { kind: 'check', snapshotId, repository: 'local' } },
		settings: { method: 'PUT', body: settings },
		'retention-preview': { method: 'POST', body: retentionPolicy },
		cleanup: { method: 'POST', body: { kind: 'cleanup', confirmation: 'DELETE_EXPIRED' } },
		'remote-settings': { method: 'PUT', body: { ...remote, initialize: false } },
		'media-settings': { method: 'PUT', body: { ...routes[8].data } },
		export: { method: 'POST', body: { kind: 'export', snapshotId, repository: 'local', encryptionPassword: exportPassword } },
		'restore-rehearsal': { method: 'POST', body: { kind: 'restore-rehearsal', snapshotId, repository: 'local', confirmation: 'REHEARSAL' } },
		'download-ticket': { method: 'GET', body: {} },
	};

	beforeAll(async () => {
		// The fake manager and database are loopback-only disposable test fixtures.
		expect(process.env.NODE_ENV).toBe('test');
		expect(loadConfig().db).toMatchObject({ host: '127.0.0.1', port: 54312, db: 'test-misskey' });
		server = createServer((request, response) => {
			void (async () => {
				let text = '';
				for await (const chunk of request) text += chunk;
				const entry = {
					method: request.method, path: request.url, authorization: request.headers.authorization,
					actor: request.headers['x-captraw-actor'] as string | undefined,
					body: text ? JSON.parse(text) as Record<string, unknown> : {},
				};
				requests.push(entry);
				if (entry.authorization !== 'Bearer ' + managerToken) { response.writeHead(401).end(); return; }
				if (request.url === '/v1/exports/' + jobId) {
					response.writeHead(200, { 'content-type': 'application/x-tar', 'content-length': exportBytes.length });
					response.write(exportBytes.subarray(0, 16));
					if (gateExport) await new Promise<void>(resolve => { finishExport = resolve; });
					response.end(exportBytes.subarray(16));
					return;
				}
				response.setHeader('content-type', 'application/json');
				if (request.url === '/v1/history') response.end(JSON.stringify({ jobs: [{ id: jobId, exportAvailable: true }], snapshots: [] }));
				else if (['/v1/status', '/v1/jobs', '/v1/settings', '/v1/retention-preview', '/v1/remote-settings', '/v1/media-settings'].includes(request.url ?? '')) response.end(JSON.stringify({ accepted: true }));
				else response.writeHead(404).end(JSON.stringify({ error: { code: 'NOT_FOUND' } }));
			})().catch(() => { response.writeHead(500).end(); });
		});
		await new Promise<void>((resolve, reject) => { server!.once('error', reject); server!.listen(4310, '127.0.0.1', resolve); });
		db = await initTestDb(true);
		admin = await signup({ username: 'backup_http_admin', password: accountPassword });
		ordinary = await signup({ username: 'backup_http_ordinary' });
		thirdPartyToken = await createAppToken(admin, ['read:account', 'write:admin:roles']);
		await sendEnvUpdateRequest({ key: 'MISSKEY_TEST_CHECK_DUPLICATED_TOTP', value: '1' });
	});

	afterEach(async () => {
		finishExport?.();
		finishExport = undefined;
		gateExport = false;
		if (db && admin) await db.getRepository(MiUserProfile).update({ userId: admin.id }, { twoFactorEnabled: false, twoFactorSecret: null });
	});
	afterAll(async () => {
		try {
			await sendEnvUpdateRequest({ key: 'MISSKEY_TEST_CHECK_DUPLICATED_TOTP', value: '0' });
		} finally {
			await db?.destroy();
			if (server?.listening) await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
		}
	});

	async function request(name: string, data: Record<string, unknown>, user?: { token: string; bearer?: boolean }): Promise<Reply> {
		const response = await relativeFetch('api/admin/backups/' + name, {
			method: 'POST', headers: { 'content-type': 'application/json', ...(user?.bearer ? { authorization: 'Bearer ' + user.token } : {}) },
			body: JSON.stringify({ ...data, ...(user && !user.bearer ? { i: user.token } : {}) }),
		});
		return { status: response.status, body: await response.json() as Reply['body'] };
	}

	for (const actor of ['anonymous', 'ordinary', 'third-party'] as const) {
		test.each(routes)(`${actor} cannot call $name`, async route => {
			const before = requests.length;
			const user = actor === 'ordinary' ? ordinary : actor === 'third-party' ? { token: thirdPartyToken, bearer: true } : undefined;
			const reply = await request(route.name, { ...route.data, password: accountPassword }, user);
			expect(reply.status).toBe(actor === 'ordinary' ? 403 : 400);
			expect(reply.body.error?.code).toBe(actor === 'ordinary' ? 'ROLE_PERMISSION_DENIED' : 'ACCESS_DENIED');
			expect(requests).toHaveLength(before);
		});
	}

	test.each(routes)('native administrator reaches only the fixed manager route for $name', async route => {
		const before = requests.length;
		const reply = await request(route.name, { ...route.data, ...(route.sensitive ? { password: accountPassword } : {}) }, admin);
		expect(reply.status).toBe(200);
		expect(requests).toHaveLength(before + 1);
		expect(requests.at(-1)).toMatchObject({ path: route.path, authorization: 'Bearer ' + managerToken, actor: admin.id, ...forwarded[route.name] });
		expect(requests.at(-1)?.body).not.toHaveProperty('i');
		expect(requests.at(-1)?.body).not.toHaveProperty('password');
		expect(requests.at(-1)?.body).not.toHaveProperty('token');
		expect(JSON.stringify(reply.body)).not.toContain(managerToken);
		expect(JSON.stringify(reply.body)).not.toContain(accountPassword);
	});

	test.each(routes.filter(route => route.sensitive))('wrong account password blocks $name before contacting the manager', async route => {
		const before = requests.length;
		const reply = await request(route.name, { ...route.data, password: 'wrong-password' }, admin);
		expect(reply.status).toBe(400);
		expect(reply.body.error).toMatchObject({ code: 'BACKUP_OPERATION_FAILED', info: { reason: 'REAUTHENTICATION_REQUIRED' } });
		expect(requests).toHaveLength(before);
	});

	test.each(routes.filter(route => route.sensitive))('enabled TOTP is required, validated and single-use for $name', async route => {
		const secret = new OTPAuth.Secret();
		await db!.getRepository(MiUserProfile).update({ userId: admin.id }, { twoFactorEnabled: true, twoFactorSecret: secret.base32 });
		const before = requests.length;
		const missing = await request(route.name, { ...route.data, password: accountPassword }, admin);
		expect(missing.status).toBe(400);
		expect(missing.body.error?.info?.reason).toBe('TWO_FACTOR_REQUIRED');
		const invalid = await request(route.name, { ...route.data, password: accountPassword, token: 'not-a-totp' }, admin);
		expect(invalid.status).toBe(400);
		expect(invalid.body.error?.info?.reason).toBe('REAUTHENTICATION_REQUIRED');
		expect(requests).toHaveLength(before);
		const token = OTPAuth.TOTP.generate({ secret, digits: 6 });
		const accepted = await request(route.name, { ...route.data, password: accountPassword, token }, admin);
		expect(accepted.status).toBe(200);
		expect(requests).toHaveLength(before + 1);
		expect(requests.at(-1)?.body).not.toHaveProperty('token');
		const duplicate = await request(route.name, { ...route.data, password: accountPassword, token }, admin);
		expect(duplicate.status).toBe(400);
		expect(duplicate.body.error?.info?.reason).toBe('REAUTHENTICATION_REQUIRED');
		expect(requests).toHaveLength(before + 1);
	});

	test('a one-use bearer ticket streams only the selected export without forwarding the manager token', async () => {
		const issued = await request('download-ticket', { jobId, password: accountPassword }, admin);
		expect(issued.status).toBe(200);
		expect(issued.body.url).toMatch(/^\/api\/admin\/backups\/download\?ticket=[0-9a-f]{64}$/);
		const before = requests.length;
		gateExport = true;
		const downloaded = await relativeFetch(issued.body.url!.slice(1) + '&url=https://untrusted.invalid/ignored', { signal: AbortSignal.timeout(5000) });
		expect(downloaded.status).toBe(200);
		expect(downloaded.headers.get('content-type')).toBe('application/x-tar');
		expect(downloaded.headers.get('content-disposition')).toBe('attachment; filename="captraw-backup-' + jobId + '.tar"');
		expect(downloaded.headers.get('cache-control')).toBe('no-store');
		expect(downloaded.headers.get('referrer-policy')).toBe('no-referrer');
		expect(downloaded.headers.get('authorization')).toBeNull();
		// The first bytes must reach the browser before the manager releases its tail.
		const iterator = downloaded.body![Symbol.asyncIterator]();
		const first = await iterator.next();
		expect(Buffer.from(first.value)).toEqual(exportBytes.subarray(0, 16));
		finishExport!();
		finishExport = undefined;
		gateExport = false;
		const chunks: Buffer[] = [Buffer.from(first.value)];
		for (;;) {
			const next = await iterator.next();
			if (next.done) break;
			chunks.push(Buffer.from(next.value));
		}
		expect(Buffer.concat(chunks)).toEqual(exportBytes);
		expect(requests).toHaveLength(before + 1);
		expect(requests.at(-1)).toMatchObject({ method: 'GET', path: '/v1/exports/' + jobId, authorization: 'Bearer ' + managerToken });
		const repeated = await relativeFetch(issued.body.url!.slice(1));
		expect(repeated.status).toBe(403);
		expect(requests).toHaveLength(before + 1);
	});

	test('concurrent redemption permits exactly one download', async () => {
		const issued = await request('download-ticket', { jobId, password: accountPassword }, admin);
		expect(issued.status).toBe(200);
		const before = requests.length;
		const replies = await Promise.all([relativeFetch(issued.body.url!.slice(1)), relativeFetch(issued.body.url!.slice(1))]);
		expect(replies.map(reply => reply.status).sort()).toEqual([200, 403]);
		for (const reply of replies) await reply.arrayBuffer();
		expect(requests).toHaveLength(before + 1);
	});

	test.each(['invalid', 'b'.repeat(64)])('malformed or nonexistent download ticket is denied without the manager', async ticket => {
		const before = requests.length;
		const reply = await relativeFetch('api/admin/backups/download?ticket=' + ticket);
		expect(reply.status).toBe(403);
		expect(requests).toHaveLength(before);
	});
});
