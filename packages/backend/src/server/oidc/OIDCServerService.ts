/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Inject, Injectable } from '@nestjs/common';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { bindThis } from '@/decorators.js';
import { OIDCKeypairService } from '@/core/OIDCKeypairService.js';
import { OIDCTokenService } from '@/core/OIDCTokenService.js';
import type { Config } from '@/config.js';
import { DI } from '@/di-symbols.js';
import type { AccessTokensRepository, UsersRepository } from '@/models/_.js';
import { LoggerService } from '@/core/LoggerService.js';
import Logger from '@/logger.js';

@Injectable()
export class OIDCServerService {
	private logger: Logger;

	constructor(
		@Inject(DI.config)
		private config: Config,

		@Inject(DI.accessTokensRepository)
		private accessTokensRepository: AccessTokensRepository,

		@Inject(DI.usersRepository)
		private usersRepository: UsersRepository,

		private oidcTokenService: OIDCTokenService,

		private oidcKeypairService: OIDCKeypairService,
		loggerService: LoggerService,
	) {
		this.logger = loggerService.getLogger('oidc');
	}

	@bindThis
	public async createServer(fastify: FastifyInstance): Promise<void> {
		// GET /oauth/jwks
		fastify.get('/jwks', async (_request, reply) => {
			reply.header('Content-Type', 'application/json');
			reply.header('Cache-Control', 'public, max-age=604800'); // 1 week

			const keys = await this.oidcKeypairService.getAllPublicKeysForJWKS();

			return {
				keys,
			};
		});

		// GET /oauth/userinfo (OIDC spec requires GET)
		fastify.get('/userinfo', async (request: FastifyRequest, reply: FastifyReply) => {
			return this.handleUserinfo(request, reply);
		});

		// POST /oauth/userinfo (OIDC spec also allows POST)
		fastify.post('/userinfo', async (request: FastifyRequest, reply: FastifyReply) => {
			return this.handleUserinfo(request, reply);
		});
	}

	@bindThis
	private async handleUserinfo(request: FastifyRequest, reply: FastifyReply): Promise<Record<string, unknown>> {
		// Extract Bearer token from Authorization header
		const authHeader = request.headers.authorization;
		if (!authHeader || !authHeader.startsWith('Bearer ')) {
			reply.code(401);
			return {
				error: 'invalid_token',
				error_description: 'Missing or invalid authorization header',
			};
		}

		const token = authHeader.slice(7);

		// Find the access token in database
		const accessToken = await this.accessTokensRepository.findOneBy({ token });
		if (!accessToken) {
			this.logger.warn('Invalid token used for userinfo');
			reply.code(401);
			return {
				error: 'invalid_token',
				error_description: 'Invalid or expired token',
			};
		}

		// Check that the token has the 'openid' scope (OIDC requirement)
		if (!accessToken.permission.includes('openid')) {
			this.logger.warn('Token without openid scope used for userinfo');
			reply.code(403);
			return {
				error: 'insufficient_scope',
				error_description: 'Token does not have the required openid scope',
			};
		}

		// Fetch user information
		const user = await this.usersRepository.findOneBy({ id: accessToken.userId });
		if (!user) {
			this.logger.warn(`User not found for token: ${accessToken.userId}`);
			reply.code(500);
			return {
				error: 'server_error',
				error_description: 'User not found',
			};
		}

		const userinfo = await this.oidcTokenService.getUserClaims(user, accessToken.permission);

		reply.header('Content-Type', 'application/json');
		reply.header('Cache-Control', 'no-store');
		return userinfo;
	}
}
