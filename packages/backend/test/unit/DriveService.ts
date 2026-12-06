/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

process.env.NODE_ENV = 'test';

import { afterAll, beforeAll, beforeEach, describe, test, expect } from 'vitest';
import { Test } from '@nestjs/testing';
import {
	DeleteObjectCommand,
	DeleteObjectCommandOutput,
	InvalidObjectState,
	NoSuchKey,
	S3Client,
} from '@aws-sdk/client-s3';
import { mockClient } from 'aws-sdk-client-mock';
import { GlobalModule } from '@/GlobalModule.js';
import { DriveService } from '@/core/DriveService.js';
import { CoreModule } from '@/core/CoreModule.js';
import type { TestingModule } from '@nestjs/testing';

describe('DriveService', () => {
	let app: TestingModule;
	let driveService: DriveService;
	const s3Mock = mockClient(S3Client);

	beforeAll(async () => {
		app = await Test.createTestingModule({
			imports: [GlobalModule, CoreModule],
			providers: [DriveService],
		}).compile();
		app.enableShutdownHooks();
		driveService = app.get<DriveService>(DriveService);
	});

	beforeEach(async () => {
		s3Mock.reset();
	});

	afterAll(async () => {
		await app.close();
	});

	describe('Object storage', () => {
		test('delete a file', async () => {
			s3Mock.on(DeleteObjectCommand)
				.resolves({} as DeleteObjectCommandOutput);

			await driveService.deleteObjectStorageFile('peace of the world');
		});

		test('delete a file then unexpected error', async () => {
			s3Mock.on(DeleteObjectCommand)
				.rejects(new InvalidObjectState({ $metadata: {}, message: '' }));

			await expect(driveService.deleteObjectStorageFile('unexpected')).rejects.toThrow(Error);
		});

		test('delete a file with no valid key', async () => {
			// Some S3 implementations returns 404 Not Found on deleting with a non-existent key
			s3Mock.on(DeleteObjectCommand)
				.rejects(new NoSuchKey({ $metadata: {}, message: 'allowed error.' }));

			await driveService.deleteObjectStorageFile('lol no way');
		});

		test('delete a file with a retryable network error (TimeoutError name)', async () => {
			const timeoutErr = new Error('Timeout awaiting lookup');
			timeoutErr.name = 'TimeoutError';
			s3Mock.on(DeleteObjectCommand).rejects(timeoutErr);

			await expect(driveService.deleteObjectStorageFile('timeout')).rejects.toThrow(/retryable/);
		});

		test('delete a file with a retryable network error (ETIMEDOUT code)', async () => {
			const netErr = Object.assign(new Error('queryA ETIMEOUT storage.example.com'), { code: 'ETIMEDOUT' });
			s3Mock.on(DeleteObjectCommand).rejects(netErr);

			await expect(driveService.deleteObjectStorageFile('dns-timeout')).rejects.toThrow(/retryable/);
		});

		test('delete a file then a permanent error includes the error name', async () => {
			const accessDenied = new Error('Access Denied');
			accessDenied.name = 'AccessDenied';
			s3Mock.on(DeleteObjectCommand).rejects(accessDenied);

			await expect(driveService.deleteObjectStorageFile('denied')).rejects.toThrow(/AccessDenied/);
		});

		test('delete a file that is missing (NotFound name) is skipped', async () => {
			const notFound = new Error('Not Found');
			notFound.name = 'NotFound';
			s3Mock.on(DeleteObjectCommand).rejects(notFound);

			await driveService.deleteObjectStorageFile('missing-by-name');
		});

		test('delete a file that is missing (404 metadata) is skipped', async () => {
			const notFound = Object.assign(new Error('Not Found'), { $metadata: { httpStatusCode: 404 } });
			s3Mock.on(DeleteObjectCommand).rejects(notFound);

			await driveService.deleteObjectStorageFile('missing-by-404');
		});
	});
});
