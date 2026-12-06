/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { generateKeyPair, jwtVerify } from 'jose';
import { mockDeep } from 'vitest-mock-extended';
import { OIDCTokenService } from '@/core/OIDCTokenService.js';
import { OIDCKeypairService } from '@/core/OIDCKeypairService.js';
import type { Config } from '@/config.js';
import type { MiUser, UserProfilesRepository } from '@/models/_.js';

describe('OIDC granted claims', () => {
	const profiles = mockDeep<UserProfilesRepository>();
	const keys = mockDeep<OIDCKeypairService>();
	const user = { id: 'user-id', username: 'alice', name: 'Alice', avatarUrl: 'https://example.test/avatar' } as MiUser;
	const service = new OIDCTokenService({ url: 'https://example.test' } as Config, profiles, keys);
	let keypair: Awaited<ReturnType<typeof generateKeyPair>>;

	beforeAll(async () => {
		keypair = await generateKeyPair('RS256');
		keys.getOrGenerateKeyPair.mockResolvedValue({ ...keypair, kid: 'persistent-key', publicKeyPem: '', privateKeyPem: '' } as Awaited<ReturnType<OIDCKeypairService['getOrGenerateKeyPair']>>);
	});

	beforeEach(() => {
		vi.clearAllMocks();
		profiles.findOneBy.mockResolvedValue({ email: 'alice@example.test', emailVerified: true } as NonNullable<Awaited<ReturnType<UserProfilesRepository['findOneBy']>>>);
	});

	test.each([
		{ scopes: ['openid'], expected: { sub: 'user-id' } },
		{ scopes: ['openid', 'profile'], expected: { sub: 'user-id', preferred_username: 'alice', name: 'Alice', picture: 'https://example.test/avatar' } },
		{ scopes: ['openid', 'email'], expected: { sub: 'user-id', email: 'alice@example.test', email_verified: true } },
	])('ID token and UserInfo disclose only $scopes', async ({ scopes, expected }) => {
		const token = await service.generateIdToken(user, 'client-id', { scopes, nonce: 'nonce', authTime: 123 });
		const { payload, protectedHeader } = await jwtVerify(token, keypair.publicKey, { issuer: 'https://example.test', audience: 'client-id' });
		expect(protectedHeader.kid).toBe('persistent-key');
		expect(payload.nonce).toBe('nonce');
		expect(payload.auth_time).toBe(123);
		const claims = Object.fromEntries(Object.entries(payload).filter(([key]) => !['aud', 'iss', 'iat', 'exp', 'auth_time', 'nonce'].includes(key)));
		expect(claims).toEqual(expected);
		expect(await service.getUserClaims(user, scopes)).toEqual(expected);
		if (!scopes.includes('email')) expect(profiles.findOneBy).not.toHaveBeenCalled();
	});

	test('access-token helper uses its granted scopes instead of option scopes', async () => {
		const response = await service.generateAccessTokenResponse(user, 'client-id', 'access', ['openid'], { scopes: ['email', 'profile'] });
		const { payload } = await jwtVerify(response.id_token, keypair.publicKey);
		expect(payload).not.toHaveProperty('email');
		expect(payload).not.toHaveProperty('preferred_username');
	});

	test('missing email does not invent email verification claims', async () => {
		profiles.findOneBy.mockResolvedValue(null);
		expect(await service.getUserClaims(user, ['openid', 'email'])).toEqual({ sub: user.id });
	});
});
