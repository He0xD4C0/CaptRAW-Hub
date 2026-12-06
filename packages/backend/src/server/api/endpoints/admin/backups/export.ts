/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Injectable } from '@nestjs/common';
import { Endpoint } from '@/server/api/endpoint-base.js';
import { BackupManagementError, BackupManagementService } from '@/core/BackupManagementService.js';
import { ApiError } from '@/server/api/error.js';

export const meta = {
	tags: ['admin'],
	requireCredential: true,
	requireAdmin: true,
	secure: true,
	limit: { duration: 60_000, max: 10 },
	errors: {
		operationFailed: { message: 'Backup management operation failed.', code: 'BACKUP_OPERATION_FAILED', id: '0004b635-9f6f-4605-a716-760de72b1a33' },
	},
	res: { type: 'object', optional: false, nullable: false, additionalProperties: true },
} as const;

export const paramDef = {
	type: 'object',
	properties: {
		snapshotId: {
			type: 'string',
			pattern: '^[0-9a-f]{64}$',
		},
		repository: {
			type: 'string',
			enum: ['local', 'remote'],
			default: 'local',
		},
		encryptionPassword: {
			type: 'string',
			minLength: 16,
			maxLength: 1024,
		},
		password: {
			type: 'string',
			minLength: 1,
			maxLength: 1024,
		},
		token: {
			type: 'string',
			nullable: true,
			maxLength: 128,
		},
	},
	required: ['snapshotId', 'encryptionPassword', 'password'],
} as const;

@Injectable()
export default class extends Endpoint<typeof meta, typeof paramDef> { // eslint-disable-line import/no-default-export
	constructor(service: BackupManagementService) {
		super(meta, paramDef, async (ps, me) => {
			try {
				await service.reauthenticate(me.id, ps.password, ps.token);
				return await service.request('POST', '/v1/jobs', me.id, { kind: 'export', snapshotId: ps.snapshotId, repository: ps.repository, encryptionPassword: ps.encryptionPassword });
			} catch (error) {
				if (error instanceof BackupManagementError) throw new ApiError(meta.errors.operationFailed, { reason: error.code });
				throw error;
			}
		});
	}
}
