/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { generateKeyPair } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import { DataSource, IsNull, type EntityManager } from 'typeorm';
import { DI } from '@/di-symbols.js';
import type { MiMeta, UsedUsernamesRepository, UsersRepository } from '@/models/_.js';
import { MiUser } from '@/models/User.js';
import { MiUserProfile } from '@/models/UserProfile.js';
import { IdService } from '@/core/IdService.js';
import { MiUserKeypair } from '@/models/UserKeypair.js';
import { MiUsedUsername } from '@/models/UsedUsername.js';
import { generateNativeUserToken } from '@/misc/token.js';
import { UserEntityService } from '@/core/entities/UserEntityService.js';
import { bindThis } from '@/decorators.js';
import UsersChart from '@/core/chart/charts/users.js';
import { UtilityService } from '@/core/UtilityService.js';
import { UserService } from '@/core/UserService.js';
import { SystemAccountService } from '@/core/SystemAccountService.js';
import { MetaService } from '@/core/MetaService.js';

@Injectable()
export class SignupService {
	constructor(
		@Inject(DI.db)
		private db: DataSource,

		@Inject(DI.meta)
		private meta: MiMeta,

		@Inject(DI.usersRepository)
		private usersRepository: UsersRepository,

		@Inject(DI.usedUsernamesRepository)
		private usedUsernamesRepository: UsedUsernamesRepository,

		private utilityService: UtilityService,
		private userService: UserService,
		private userEntityService: UserEntityService,
		private idService: IdService,
		private systemAccountService: SystemAccountService,
		private metaService: MetaService,
		private usersChart: UsersChart,
	) {
	}

	@bindThis
	public async signup(opts: {
		username: MiUser['username'];
		password?: string | null;
		passwordHash?: MiUserProfile['password'] | null;
		host?: string | null;
		ignorePreservedUsernames?: boolean;
		/** @deprecated TEMPORARY: expires 2026-08-31. Remove after that date. */
		customId?: string | null;
	}, beforeCommit?: (manager: EntityManager, account: MiUser) => Promise<void>) {
		const { username, password, passwordHash, host } = opts;
		let hash = passwordHash;

		await this.validateSignupInput(username, password, opts.ignorePreservedUsernames);
		if (password != null && passwordHash == null) {
			hash = await bcrypt.hash(password, await bcrypt.genSalt(8));
		}

		const secret = generateNativeUserToken();

		// TEMPORARY: customId support — expires 2026-08-31, remove after that date.
		let userId = this.idService.gen();
		if (opts.customId) {
			if (Date.now() >= Date.UTC(2026, 7, 31)) throw new Error('CUSTOM_ID_EXPIRED');
			if (opts.customId.length > 32 || opts.customId.length < 1) {
				throw new Error('INVALID_CUSTOM_ID');
			}
			if (await this.usersRepository.exists({ where: { id: opts.customId } })) {
				throw new Error('DUPLICATED_ID');
			}
			userId = opts.customId;
		}

		const keyPair = await new Promise<string[]>((res, rej) =>
			generateKeyPair('rsa', {
				modulusLength: 2048,
				publicKeyEncoding: {
					type: 'spki',
					format: 'pem',
				},
				privateKeyEncoding: {
					type: 'pkcs8',
					format: 'pem',
					cipher: undefined,
					passphrase: undefined,
				},
			}, (err, publicKey, privateKey) =>
				err ? rej(err) : res([publicKey, privateKey]),
			));

		let account!: MiUser;

		// Start transaction
		await this.db.transaction(async transactionalEntityManager => {
			// ローカルユーザーのユーザー名は host が NULL のため、(usernameLower, host) の
			// 複合ユニークインデックスでは重複を防げない（NULLは互いにdistinct扱い）。
			// 同一ユーザー名の並行サインアップをトランザクション単位のadvisory lockで直列化し、
			// チェック→挿入のTOCTOU競合を排除する。
			await transactionalEntityManager.query(
				'SELECT pg_advisory_xact_lock(hashtext($1))',
				[`signup:username:${username.toLowerCase()}`],
			);

			const exist = await transactionalEntityManager.findOneBy(MiUser, {
				usernameLower: username.toLowerCase(),
				host: IsNull(),
			});

			if (exist) throw new Error('DUPLICATED_USERNAME');

			account = await transactionalEntityManager.save(new MiUser({
				id: userId,
				username: username,
				usernameLower: username.toLowerCase(),
				host: this.utilityService.toPunyNullable(host),
				token: secret,
			}));

			await transactionalEntityManager.save(new MiUserKeypair({
				publicKey: keyPair[0],
				privateKey: keyPair[1],
				userId: account.id,
			}));

			await transactionalEntityManager.save(new MiUserProfile({
				userId: account.id,
				autoAcceptFollowed: true,
				password: hash,
			}));

			await transactionalEntityManager.save(new MiUsedUsername({
				createdAt: new Date(),
				username: username.toLowerCase(),
			}));

			if (beforeCommit) await beforeCommit(transactionalEntityManager, account);
		});

		this.usersChart.update(account, true);
		this.userService.notifySystemWebhook(account, 'userCreated');

		if (this.meta.rootUserId == null) {
			await this.metaService.update({ rootUserId: account.id });
		}

		return { account, secret };
	}

	/** Shared by immediate and email-pending registration; no QQ-specific validation fork. */
	@bindThis
	public async validateSignupInput(username: string, password?: string | null, ignorePreservedUsernames = false): Promise<void> {
		// Validate username
		if (typeof username !== 'string' || !this.userEntityService.validateLocalUsername(username)) {
			throw new Error('INVALID_USERNAME');
		}

		if (password != null) {
			// Validate password
			if (typeof password !== 'string' || !this.userEntityService.validatePassword(password)) {
				throw new Error('INVALID_PASSWORD');
			}
		}

		// Check username duplication
		if (await this.usersRepository.exists({ where: { usernameLower: username.toLowerCase(), host: IsNull() } })) {
			throw new Error('DUPLICATED_USERNAME');
		}

		// Check deleted username duplication
		if (await this.usedUsernamesRepository.exists({ where: { username: username.toLowerCase() } })) {
			throw new Error('USED_USERNAME');
		}

		if (!ignorePreservedUsernames && this.meta.rootUserId != null) {
			const isPreserved = this.meta.preservedUsernames.map(x => x.toLowerCase()).includes(username.toLowerCase());
			if (isPreserved) {
				throw new Error('USED_USERNAME');
			}

			const hasProhibitedWords = this.utilityService.isKeyWordIncluded(username.toLowerCase(), this.meta.prohibitedWordsForNameOfUser);
			if (hasProhibitedWords) {
				throw new Error('USED_USERNAME');
			}
		}
	}
}
