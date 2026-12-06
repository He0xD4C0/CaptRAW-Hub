/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { spawnSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareDumps } from './backup-utils.mjs';

const args = process.argv.slice(2);
const environment = process.env.BACKUP_ENV ?? 'production';
if (!['production', 'development', 'rehearsal'].includes(environment)) throw new Error('Choose a valid BACKUP_ENV.');
const directory = process.env.BACKUP_DIR ?? fileURLToPath(new URL('../../backup/data/', import.meta.url));
if (args.includes('--list')) {
  console.log(JSON.stringify(readdirSync(directory).filter((name) => name.endsWith('.sql.gz')).sort().reverse().map((name) => ({ name, bytes: statSync(join(directory, name)).size, readOnly: true })), null, 2));
} else if (args[0] === '--compare') {
  if (!args[1] || !args[2]) throw new Error('Use --compare <fileA> <fileB>.');
  const result = compareDumps(args[1], args[2]);
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.identical && !result.error ? 0 : 1;
} else if (args.includes('--restore') || args.includes('--daemon') || args.includes('--watch')) {
  throw new Error('Legacy direct restore/dump/daemon operations are retired. Use the admin backup page; restoration is restricted to rehearsal.');
} else {
  if (args.length && !['--once', '--status', '--history', '--check'].includes(args[0])) throw new Error('Use --once, --status, --history, --check, --list or --compare.');
  const result = spawnSync('docker', ['exec', 'captraw-' + environment + '-backup-manager', 'node', '/backup-manager/src/cli.mjs', ...args], { stdio: 'inherit', shell: false });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}
