/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

export const CAPTCHA_RESPONSE_FIELDS = {
	enableHcaptcha: 'hcaptcha-response',
	enableMcaptcha: 'm-captcha-response',
	enableRecaptcha: 'g-recaptcha-response',
	enableTurnstile: 'turnstile-response',
	enableTestcaptcha: 'testcaptcha-response',
} as const;

export type CaptchaResponses = Partial<Record<typeof CAPTCHA_RESPONSE_FIELDS[keyof typeof CAPTCHA_RESPONSE_FIELDS], string | null>>;

export function hasAllCaptchaResponses(meta: Partial<Record<keyof typeof CAPTCHA_RESPONSE_FIELDS, boolean>>, responses: CaptchaResponses): boolean {
	return Object.entries(CAPTCHA_RESPONSE_FIELDS).every(([flag, field]) => !meta[flag as keyof typeof CAPTCHA_RESPONSE_FIELDS] || !!responses[field]);
}
