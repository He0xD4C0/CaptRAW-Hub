/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { Injectable } from '@nestjs/common';
import { UserEntityService } from '@/core/entities/UserEntityService.js';
import type { MiLocalUser } from '@/models/User.js';
import { FastifyReplyError } from '@/misc/fastify-reply-error.js';
import { bindThis } from '@/decorators.js';
import { SigninService } from './SigninService.js';
import { SignupFlowService, type SignupInput } from './SignupFlowService.js';
import type { FastifyRequest, FastifyReply } from 'fastify';

@Injectable()
export class SignupApiService {
	constructor(
		private signupFlowService: SignupFlowService,
		private userEntityService: UserEntityService,
		private signinService: SigninService,
	) {}

	@bindThis
	public async signup(request: FastifyRequest<{ Body: SignupInput }>, reply: FastifyReply) {
		try {
			const result = await this.signupFlowService.start(request.body);
			if (result.pending) return reply.code(204).send();
			return {
				...await this.userEntityService.pack(result.account, result.account, {
					schema: 'MeDetailed', includeSecrets: true,
				}),
				token: result.secret,
			};
		} catch (error) {
			return this.sendError(reply, error);
		}
	}

	@bindThis
	public async signupPending(request: FastifyRequest<{ Body: { code: string } }>, reply: FastifyReply) {
		try {
			const { account } = await this.signupFlowService.complete(request.body?.code);
			return this.signinService.signin(request, reply, account as MiLocalUser);
		} catch (error) {
			return this.sendError(reply, error);
		}
	}

	private sendError(reply: FastifyReply, error: unknown) {
		const message = error instanceof Error ? error.message : '';
		const duplicate = (error as { driverError?: { code?: string } } | null)?.driverError?.code === '23505';
		const code = duplicate ? 'DUPLICATED_IDENTITY_OR_USERNAME'
			: /^[A-Z][A-Z0-9_]+$/.test(message) ? message : 'REGISTRATION_FAILED';
		const status = error instanceof FastifyReplyError ? error.statusCode
			: duplicate ? 409 : code === 'REGISTRATION_FAILED' ? 500 : 400;
		return reply.code(status).send({
			error: { code, message: code, id: '4b174f99-8b74-4c74-8aa4-42cc37fc8bf2' },
		});
	}
}

