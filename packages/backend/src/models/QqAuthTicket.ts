/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

export type QqAuthClient = 'web' | 'android';

export interface VerifiedQqIdentity {
	channel: 'web' | 'sso';
	appId: string;
	openId: string;
	unionId: string | null;
	nickname: string;
	avatarUrl: string;
}

@Entity('qq_auth_ticket')
export class MiQqAuthTicket {
	@PrimaryColumn('varchar', { length: 64, primaryKeyConstraintName: 'PK_qq_auth_ticket_hash' })
	public hash: string;

	@Column('jsonb')
	public identity: VerifiedQqIdentity;

	@Column('varchar', { length: 8 })
	public client: QqAuthClient;

	@Index('IDX_qq_auth_ticket_expiresAt')
	@Column('timestamp with time zone')
	public expiresAt: Date;
}

