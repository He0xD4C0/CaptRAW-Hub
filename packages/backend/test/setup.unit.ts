/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { load } from 'js-yaml';

/**
 * テスト実行前に、コンパイル済み設定がテストDBを指していることを確認する。
 * NODE_ENV=test 時に dropSchema が走るため、誤って本番DBを消さないための安全弁。
 * （postgres.ts 側の安全弁と二重化している）
 */
function assertTestDatabase(): void {
	const candidates = [
		path.resolve(process.cwd(), '.config/test.yml'),
		path.resolve(process.cwd(), '../../.config/test.yml'),
	];
	let cfg: any = null;
	for (const p of candidates) {
		if (fs.existsSync(p)) {
			try { cfg = load(fs.readFileSync(p, 'utf8')); break; } catch { /* ignore */ }
		}
	}
	if (cfg == null) return; // 設定が見つからない場合は postgres.ts 側の安全弁に任せる
	const db = cfg.db ?? {};
	if (!(db.host === '127.0.0.1' && db.port === 54312 && db.db === 'test-misskey')) {
		throw new Error('Aborted: unit tests require the test database (127.0.0.1:54312/test-misskey) in .config/test.yml. Refusing to run tests against a non-test database.');
	}
}

export default function setup() {
	assertTestDatabase();
	// DBはUTC（っぽい）ので、テスト側も合わせておく
	process.env.TZ = 'UTC';
	process.env.NODE_ENV = 'test';
}
