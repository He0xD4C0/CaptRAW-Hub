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
	limit: { duration: 60_000, max: 4 },
	errors: {
		operationFailed: { message: 'Backup cleanup could not be started.', code: 'BACKUP_OPERATION_FAILED', id: 'c7b04a66-3122-4a51-99ef-cbe73c8ea08b' },
	},
	res: { type: 'object', optional: false, nullable: false, additionalProperties: true },
} as const;

export const paramDef = {
	type: 'object',
	properties: {
		confirmation: { type: 'string', enum: ['DELETE_EXPIRED'] },
		password: { type: 'string', minLength: 1, maxLength: 1024 },
		token: { type: 'string', nullable: true, maxLength: 128 },
	},
	required: ['confirmation', 'password'],
} as const;

@Injectable()
export default class extends Endpoint<typeof meta, typeof paramDef> { // eslint-disable-line import/no-default-export
	constructor(service: BackupManagementService) {
		super(meta, paramDef, async (ps, me) => {
			try {
				await service.reauthenticate(me.id, ps.password, ps.token);
				return await service.request('POST', '/v1/jobs', me.id, { kind: 'cleanup', confirmation: ps.confirmation });
			} catch (error) {
				if (error instanceof BackupManagementError) throw new ApiError(meta.errors.operationFailed, { reason: error.code });
				throw error;
			}
		});
	}
}
