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
		operationFailed: { message: 'Backup retention preview failed.', code: 'BACKUP_OPERATION_FAILED', id: '8c786ba8-d98a-4ed4-af90-4f05e95b3d50' },
	},
	res: { type: 'object', optional: false, nullable: false, additionalProperties: true },
} as const;

export const paramDef = {
	type: 'object',
	properties: {
		cleanupEnabled: { type: 'boolean' },
		localRetention: { type: 'string', enum: ['tiered', 'keep-all'] },
		localFullDays: { type: 'integer', minimum: 1, maximum: 30 },
		localDailyDays: { type: 'integer', minimum: 7, maximum: 3650 },
		localMonthlyMonths: { type: 'integer', minimum: 1, maximum: 120 },
		failedCheckpointDays: { type: 'integer', minimum: 1, maximum: 365 },
	},
	required: [],
} as const;

@Injectable()
export default class extends Endpoint<typeof meta, typeof paramDef> { // eslint-disable-line import/no-default-export
	constructor(service: BackupManagementService) {
		super(meta, paramDef, async (ps, me) => {
			try {
				return await service.request('POST', '/v1/retention-preview', me.id, ps, 90_000);
			} catch (error) {
				if (error instanceof BackupManagementError) throw new ApiError(meta.errors.operationFailed, { reason: error.code });
				throw error;
			}
		});
	}
}
