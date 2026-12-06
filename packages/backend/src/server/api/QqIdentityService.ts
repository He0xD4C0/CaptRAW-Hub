/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { DataSource, LessThan, type EntityManager } from 'typeorm';
import { DI } from '@/di-symbols.js';
import { MiUserProfile } from '@/models/UserProfile.js';
import { MiQqAuthTicket, type QqAuthClient, type VerifiedQqIdentity } from '@/models/QqAuthTicket.js';
import { secureRndstr } from '@/misc/secure-rndstr.js';
import { FastifyReplyError } from '@/misc/fastify-reply-error.js';

export const qqTicketLifetimeMs = 10 * 60 * 1000;

@Injectable()
export class QqIdentityService {
	constructor(
		@Inject(DI.db)
		private db: DataSource,
	) {}

	public async issue(identity: VerifiedQqIdentity, client: QqAuthClient) {
		await this.db.getRepository(MiQqAuthTicket).delete({ expiresAt: LessThan(new Date()) });
		const ticket = secureRndstr(48);
		const expiresAt = new Date(Date.now() + qqTicketLifetimeMs);
		await this.db.getRepository(MiQqAuthTicket).insert({
			hash: this.hashTicket(ticket),
			identity,
			client,
			expiresAt,
		});
		return { ticket, expiresAt };
	}

	public async read(ticket: string, manager = this.db.manager, lock = false): Promise<MiQqAuthTicket> {
		if (typeof ticket !== 'string' || !/^[a-zA-Z0-9]{32,128}$/.test(ticket)) {
			throw new FastifyReplyError(400, 'QQ_TICKET_INVALID');
		}
		const row = await manager.findOne(MiQqAuthTicket, {
			where: { hash: this.hashTicket(ticket) },
			...(lock ? { lock: { mode: 'pessimistic_write' as const } } : {}),
		});
		if (!row) throw new FastifyReplyError(400, 'QQ_TICKET_INVALID');
		if (row.expiresAt.getTime() <= Date.now()) throw new FastifyReplyError(410, 'QQ_TICKET_EXPIRED');
		return row;
	}

	/** Delete only inside the transaction which creates an account/pending or binds it. */
	public async consume(ticket: string, manager: EntityManager): Promise<MiQqAuthTicket> {
		const row = await this.read(ticket, manager, true);
		await manager.delete(MiQqAuthTicket, { hash: row.hash });
		return row;
	}

	public async findAndLink(identity: VerifiedQqIdentity): Promise<MiUserProfile | null> {
		return this.db.transaction(async manager => {
			await this.lockIdentity(identity, manager);
			const profile = await this.resolve(identity, manager);
			if (profile) await this.attach(identity, profile.userId, manager);
			return profile;
		});
	}

	/** Idempotent for the same account; never merges two accounts or replaces another identity. */
	public async attach(identity: VerifiedQqIdentity, userId: string, manager: EntityManager): Promise<void> {
		await this.lockIdentity(identity, manager);
		const owner = await this.resolve(identity, manager);
		if (owner && owner.userId !== userId) throw new FastifyReplyError(409, 'QQ_IDENTITY_CONFLICT');
		const profile = await manager.findOneOrFail(MiUserProfile, {
			where: { userId },
			lock: { mode: 'pessimistic_write' },
		});
		const field = identity.channel === 'web' ? 'qqOpenId' : 'qqSsoOpenId';
		if ((profile[field] && profile[field] !== identity.openId)
			|| (identity.unionId && profile.qqUnionId && profile.qqUnionId !== identity.unionId)) {
			throw new FastifyReplyError(409, 'QQ_IDENTITY_CONFLICT');
		}
		await manager.update(MiUserProfile, { userId }, {
			[field]: identity.openId,
			...(identity.unionId ? { qqUnionId: identity.unionId } : {}),
		});
	}

	public async assertUnbound(identity: VerifiedQqIdentity, manager: EntityManager): Promise<void> {
		await this.lockIdentity(identity, manager);
		if (await this.resolve(identity, manager)) throw new FastifyReplyError(409, 'QQ_IDENTITY_CONFLICT');
	}

	private async resolve(identity: VerifiedQqIdentity, manager: EntityManager): Promise<MiUserProfile | null> {
		const field = identity.channel === 'web' ? 'qqOpenId' : 'qqSsoOpenId';
		const direct = await manager.findOneBy(MiUserProfile, { [field]: identity.openId });
		const union = identity.unionId
			? await manager.findOneBy(MiUserProfile, { qqUnionId: identity.unionId })
			: null;
		if (direct && union && direct.userId !== union.userId) throw new FastifyReplyError(409, 'QQ_IDENTITY_CONFLICT');
		return direct ?? union;
	}

	private async lockIdentity(identity: VerifiedQqIdentity, manager: EntityManager): Promise<void> {
		const keys = ['qq:' + identity.channel + ':' + identity.openId];
		if (identity.unionId) keys.push('qq:union:' + identity.unionId);
		for (const key of keys.sort()) {
			await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [key]);
		}
	}

	private hashTicket(ticket: string): string {
		return createHash('sha256').update(ticket).digest('hex');
	}
}

