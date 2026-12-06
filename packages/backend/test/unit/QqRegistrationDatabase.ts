/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { DataSource, EntityManager } from 'typeorm';
import { initTestDb } from '../utils.js';
import { MiQqAuthTicket } from '@/models/QqAuthTicket.js';
import { MiUserPending } from '@/models/UserPending.js';
import { QqIdentityService } from '@/server/api/QqIdentityService.js';

describe('QQ proof and pending registration transactions', () => {
	let db: DataSource;
	let service: QqIdentityService;

	beforeAll(async () => {
		// initTestDb and the unit setup both require the dedicated test-misskey configuration.
		db = await initTestDb(false, [MiQqAuthTicket, MiUserPending]);
		service = new QqIdentityService(db);
	});
	beforeEach(async () => {
		await db.getRepository(MiUserPending).clear();
		await db.getRepository(MiQqAuthTicket).clear();
	});
	afterAll(async () => {
		await db?.destroy();
	});

	async function proof() {
		return service.issue({
			channel: 'sso', appId: 'unit-app', openId: 'unit-openid', unionId: 'unit-union',
			nickname: 'unit-name', avatarUrl: '',
		}, 'android');
	}

	async function savePending(manager: EntityManager, id: string, ticketValue: string) {
		const ticket = await service.consume(ticketValue, manager);
		await manager.insert(MiUserPending, {
			id, code: id, username: id, email: id + '@example.test',
			password: 'already-hashed', phone: null, qqIdentity: ticket.identity,
			qqUseProfile: false, signupClient: ticket.client,
		});
	}

	it('commits only one pending registration when two workers consume the same proof', async () => {
		const ticket = await proof();
		const attempts = await Promise.allSettled([
			db.transaction(manager => savePending(manager, 'pending-one', ticket.ticket)),
			db.transaction(manager => savePending(manager, 'pending-two', ticket.ticket)),
		]);
		expect(attempts.filter(result => result.status === 'fulfilled')).toHaveLength(1);
		expect(attempts.filter(result => result.status === 'rejected')).toHaveLength(1);
		expect(await db.getRepository(MiUserPending).count()).toBe(1);
		expect(await db.getRepository(MiQqAuthTicket).count()).toBe(0);
		const pending = await db.getRepository(MiUserPending).findOneByOrFail({});
		expect(pending.qqIdentity?.unionId).toBe('unit-union');
		expect(pending.signupClient).toBe('android');
	});

	it('rolls back both proof consumption and pending creation after a later failure', async () => {
		const ticket = await proof();
		await expect(db.transaction(async manager => {
			await savePending(manager, 'rolled-back', ticket.ticket);
			throw new Error('simulated invitation conflict');
		})).rejects.toThrow('simulated invitation conflict');
		expect(await db.getRepository(MiUserPending).count()).toBe(0);
		expect((await service.read(ticket.ticket)).identity.openId).toBe('unit-openid');
	});
});

