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
		operationFailed: { message: 'Backup management operation failed.', code: 'BACKUP_OPERATION_FAILED', id: 'b4b0ed64-c2bf-47e6-a689-c3841cb14e8b' },
	},
	res: { type: 'object', optional: false, nullable: false, additionalProperties: true },
} as const;

export const paramDef = {
	type: 'object',
	properties: {
		endpoint: {
			type: 'string',
			minLength: 1,
			maxLength: 512,
		},
		bucket: {
			type: 'string',
			minLength: 3,
			maxLength: 63,
		},
		region: {
			type: 'string',
			minLength: 1,
			maxLength: 64,
		},
		prefix: {
			type: 'string',
			maxLength: 128,
		},
		accessKey: {
			type: 'string',
			minLength: 1,
			maxLength: 256,
		},
		secretKey: {
			type: 'string',
			minLength: 1,
			maxLength: 1024,
		},
		encryptionPassword: {
			type: 'string',
			minLength: 16,
			maxLength: 1024,
		},
		initialize: {
			type: 'boolean',
			default: false,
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
	required: ['endpoint', 'bucket', 'region', 'prefix', 'accessKey', 'secretKey', 'encryptionPassword', 'password'],
} as const;

@Injectable()
export default class extends Endpoint<typeof meta, typeof paramDef> { // eslint-disable-line import/no-default-export
	constructor(service: BackupManagementService) {
		super(meta, paramDef, async (ps, me) => {
			try {
				await service.reauthenticate(me.id, ps.password, ps.token);
				const { password, token, ...remote } = ps;
				return await service.request('PUT', '/v1/remote-settings', me.id, remote);
			} catch (error) {
				if (error instanceof BackupManagementError) throw new ApiError(meta.errors.operationFailed, { reason: error.code });
				throw error;
			}
		});
	}
}
