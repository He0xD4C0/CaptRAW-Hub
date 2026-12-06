/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { readFile } from 'node:fs/promises';
import { readSecret, validSnapshotId } from './util.mjs';
const config = JSON.parse(await readFile(process.env.BACKUP_MANAGER_CONFIG ?? '/secrets/manager.json', 'utf8'));
const token = await readSecret(config.tokenFile);
const args = process.argv.slice(2);
const api = async (path, data) => {
  const response = await fetch('http://127.0.0.1:4310' + path, { method: data ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', 'x-captraw-actor': 'operator-cli' }, body: data ? JSON.stringify(data) : undefined, signal: AbortSignal.timeout(15000) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error?.code ?? 'BACKUP_REQUEST_FAILED');
  return result;
};
if (args[0] === '--status') console.log(JSON.stringify(await api('/v1/status'), null, 2));
else if (args[0] === '--history') console.log(JSON.stringify(await api('/v1/history'), null, 2));
else if (!args.length || args[0] === '--once' || args[0] === '--check') {
  const check = args[0] === '--check';
  const snapshotId = check ? args[1] : undefined;
  if (snapshotId && !validSnapshotId(snapshotId)) throw new Error('A full managed snapshot ID is required.');
  const job = await api('/v1/jobs', { kind: check ? 'check' : 'backup', snapshotId });
  console.log(JSON.stringify({ id: job.id, state: job.state }));
  for (;;) {
    await new Promise((done) => setTimeout(done, 2000));
    const history = await api('/v1/history');
    const result = history.jobs.find((item) => item.id === job.id);
    if (!result) throw new Error('BACKUP_JOB_LOST');
    if (!['queued', 'running'].includes(result.state)) {
      console.log(JSON.stringify(result, null, 2));
      process.exitCode = result.state === 'succeeded' ? 0 : result.state === 'partial' ? 2 : 1;
      break;
    }
  }
} else throw new Error('Use --once, --status, --history or --check [snapshotId].');
