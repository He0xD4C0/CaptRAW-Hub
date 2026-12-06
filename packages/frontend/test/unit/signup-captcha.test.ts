/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { describe, expect, test } from 'vitest';
import { hasAllCaptchaResponses } from '@/utility/signup-captcha.js';

describe('signup captcha responses', () => {
	test('requires every enabled provider', () => {
		const meta = { enableHcaptcha: true, enableTestcaptcha: true };
		expect(hasAllCaptchaResponses(meta, { 'hcaptcha-response': 'h' })).toBe(false);
		expect(hasAllCaptchaResponses(meta, { 'hcaptcha-response': 'h', 'testcaptcha-response': 'testcaptcha-passed' })).toBe(true);
		expect(hasAllCaptchaResponses(meta, { 'hcaptcha-response': null, 'testcaptcha-response': 'testcaptcha-passed' })).toBe(false);
	});
	test('does not require a disabled provider', () => {
		expect(hasAllCaptchaResponses({ enableHcaptcha: false }, {})).toBe(true);
	});
});
