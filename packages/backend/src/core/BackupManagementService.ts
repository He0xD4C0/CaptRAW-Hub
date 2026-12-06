/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import bcrypt from 'bcryptjs';
import { Inject, Injectable } from '@nestjs/common';
import * as Redis from 'ioredis';
import type { FastifyInstance } from 'fastify';
import { DI } from '@/di-symbols.js';
import type { Config } from '@/config.js';
import type { UserProfilesRepository } from '@/models/_.js';
import { UserAuthService } from '@/core/UserAuthService.js';
import { bindThis } from '@/decorators.js';

export class BackupManagementError extends Error {
	constructor(public readonly code: string) {
		super(code);
	}
}

@Injectable()
export class BackupManagementService {
	constructor(
		@Inject(DI.config)
		private config: Config,
		@Inject(DI.redis)
		private redisClient: Redis.Redis,
		@Inject(DI.userProfilesRepository)
		private userProfilesRepository: UserProfilesRepository,

		private userAuthService: UserAuthService,
	) {}

	@bindThis
	private connection(path: string): { url: URL; token: string } {
		const configuration = this.config.backupManager;
		if (!configuration || typeof configuration.token !== 'string' || configuration.token.length < 32) throw new BackupManagementError('NOT_CONFIGURED');
		const base = new URL(configuration.url);
		if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) throw new BackupManagementError('INVALID_CONFIGURATION');
		return { url: new URL(path, base), token: configuration.token };
	}

	@bindThis
	public async request(method: 'GET' | 'POST' | 'PUT', path: '/v1/status' | '/v1/history' | '/v1/jobs' | '/v1/settings' | '/v1/retention-preview' | '/v1/remote-settings' | '/v1/media-settings', actor: string, data?: Record<string, unknown>, timeout = 15_000): Promise<Record<string, unknown>> {
		const { url, token } = this.connection(path);
		const payload = data ? Object.fromEntries(Object.entries(data).filter(([key]) => !['i', 'password', 'token'].includes(key))) : undefined;
		let response: Response;
		try {
			response = await fetch(url, {
				method,
				headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-captraw-actor': actor },
				body: payload ? JSON.stringify(payload) : undefined,
				signal: AbortSignal.timeout(timeout),
			});
		} catch {
			throw new BackupManagementError('SERVICE_UNAVAILABLE');
		}
		const body = await response.json() as Record<string, unknown>;
		if (!response.ok) {
			const error = body.error as { code?: unknown } | undefined;
			throw new BackupManagementError(typeof error?.code === 'string' ? error.code : 'SERVICE_UNAVAILABLE');
		}
		return body;
	}

	@bindThis
	public async reauthenticate(userId: string, password?: string, token?: string | null): Promise<void> {
		const profile = await this.userProfilesRepository.findOneByOrFail({ userId });
		if (!password || !profile.password || !await bcrypt.compare(password, profile.password)) throw new BackupManagementError('REAUTHENTICATION_REQUIRED');
		if (profile.twoFactorEnabled) {
			if (!token) throw new BackupManagementError('TWO_FACTOR_REQUIRED');
			try {
				await this.userAuthService.twoFactorAuthenticate(profile, token);
			} catch {
				throw new BackupManagementError('REAUTHENTICATION_REQUIRED');
			}
		}
	}

	@bindThis
	public async downloadTicket(userId: string, jobId: string): Promise<{ url: string }> {
		if (!/^[0-9a-f-]{36}$/.test(jobId)) throw new BackupManagementError('INVALID_JOB');
		const history = await this.request('GET', '/v1/history', userId);
		const jobs = history.jobs as { id: string; exportAvailable?: boolean }[];
		if (!Array.isArray(jobs) || !jobs.some(job => job.id === jobId && job.exportAvailable)) throw new BackupManagementError('EXPORT_EXPIRED');
		const ticket = randomBytes(32).toString('hex');
		await this.redisClient.set(`backup-download:${ticket}`, jobId, 'EX', 90, 'NX');
		return { url: `/api/admin/backups/download?ticket=${ticket}` };
	}

	@bindThis
	public registerDownloadRoute(fastify: FastifyInstance): void {
		fastify.get<{ Querystring: { ticket?: string } }>('/api/admin/backups/download', async (request, reply) => {
			reply.header('Cache-Control', 'no-store');
			reply.header('Referrer-Policy', 'no-referrer');
			const ticket = request.query.ticket;
			if (!ticket || !/^[0-9a-f]{64}$/.test(ticket)) return reply.code(403).send();
			const jobId = await this.redisClient.getdel(`backup-download:${ticket}`);
			if (!jobId) return reply.code(403).send();
			const { url, token } = this.connection(`/v1/exports/${jobId}`);
			const controller = new AbortController();
			const timer = setTimeout(() => controller.abort(), 15_000);
			try {
				const response = await fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: controller.signal });
				clearTimeout(timer);
				if (!response.ok || !response.body) return reply.code(404).send();
				reply.type('application/x-tar');
				reply.header('Content-Disposition', `attachment; filename="captraw-backup-${jobId}.tar"`);
				const length = response.headers.get('content-length');
				if (length && /^\d+$/.test(length)) reply.header('Content-Length', length);
				return reply.send(Readable.fromWeb(response.body as import('node:stream/web').ReadableStream));
			} catch {
				return reply.code(503).send();
			} finally {
				clearTimeout(timer);
			}
		});
	}
}
