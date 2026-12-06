/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
const root = fileURLToPath(new URL('../', import.meta.url));
for (const folder of ['src', 'scripts', 'test']) for (const file of readdirSync(join(root, folder)).filter((name) => name.endsWith('.mjs'))) {
  const result = spawnSync(process.execPath, ['--check', join(root, folder, file)], { stdio: 'inherit' });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
