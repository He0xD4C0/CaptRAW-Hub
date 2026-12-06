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
		operationFailed: { message: 'Backup management operation failed.', code: 'BACKUP_OPERATION_FAILED', id: 'eebc028a-e1da-4bcd-8994-ad1ee6d7ec3b' },
	},
	res: { type: 'object', optional: false, nullable: false, additionalProperties: true },
} as const;

export const paramDef = {
	type: 'object',
	properties: {
		enabled: {
			type: 'boolean',
		},
		intervalMinutes: {
			type: 'integer',
			minimum: 15,
			maximum: 1440,
		},
		cleanupEnabled: {
			type: 'boolean',
		},
		localRetention: {
			type: 'string',
			enum: ['tiered', 'keep-all'],
		},
		localFullDays: {
			type: 'integer',
			minimum: 1,
			maximum: 30,
		},
		localDailyDays: {
			type: 'integer',
			minimum: 7,
			maximum: 3650,
		},
		localMonthlyMonths: {
			type: 'integer',
			minimum: 1,
			maximum: 120,
		},
		failedCheckpointDays: {
			type: 'integer',
			minimum: 1,
			maximum: 365,
		},
		remoteRetention: {
			type: 'string',
			enum: ['keep-all', 'days'],
		},
		remoteDays: {
			type: 'integer',
			minimum: 7,
			maximum: 3650,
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
	required: ['enabled', 'intervalMinutes', 'cleanupEnabled', 'localRetention', 'localFullDays', 'localDailyDays', 'localMonthlyMonths', 'failedCheckpointDays', 'remoteRetention', 'remoteDays', 'password'],
} as const;

@Injectable()
export default class extends Endpoint<typeof meta, typeof paramDef> { // eslint-disable-line import/no-default-export
	constructor(service: BackupManagementService) {
		super(meta, paramDef, async (ps, me) => {
			try {
				await service.reauthenticate(me.id, ps.password, ps.token);
				const { password, token, ...settings } = ps;
				return await service.request('PUT', '/v1/settings', me.id, settings);
			} catch (error) {
				if (error instanceof BackupManagementError) throw new ApiError(meta.errors.operationFailed, { reason: error.code });
				throw error;
			}
		});
	}
}
