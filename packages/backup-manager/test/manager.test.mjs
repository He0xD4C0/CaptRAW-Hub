/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { mkdtemp, mkdir, readFile, rm, writeFile, symlink, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { connect } from 'node:net';
import { DEFAULT_SETTINGS, Store, validateSettings } from '../src/store.mjs';
import { Manager } from '../src/manager.mjs';
import { authenticate, atomicJson, command, copyTree, fileHash, inside, inventory, stopProcessGroup, validJobId, validSnapshotId, verifyInventory } from '../src/util.mjs';

for (const earlyExit of [false, true]) test('stopping runtime frees descendant listener when parent ' + (earlyExit ? 'has already exited' : 'is still running'), { skip: process.platform !== 'linux' }, async () => {
  const grandchild = `const net=require('node:net');${earlyExit ? "process.on('SIGTERM',()=>{});" : ''}net.createServer().listen(0,'127.0.0.1',function(){console.log(JSON.stringify({port:this.address().port,pid:process.pid}));});`;
  const parent = `const {spawn}=require('node:child_process');const child=spawn(process.execPath,['-e',${JSON.stringify(grandchild)}],{stdio:['ignore','pipe','ignore']});child.stdout.once('data',chunk=>{process.stdout.write(chunk);${earlyExit ? 'process.exit(0);' : ''}});setInterval(()=>{},1000);`;
  const child = spawn(process.execPath, ['-e', parent], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    const [data] = await once(child.stdout, 'data');
    const listener = JSON.parse(data.toString());
    if (earlyExit && child.exitCode === null) await once(child, 'exit');
    await stopProcessGroup(child, 100);
    await new Promise((done) => setTimeout(done, 100));
    const result = await new Promise((done) => { const socket = connect(listener.port, '127.0.0.1'); socket.once('connect', () => { socket.destroy(); done('connected'); }); socket.once('error', (error) => done(error.code)); });
    assert.equal(result, 'ECONNREFUSED');
  } finally { await stopProcessGroup(child, 100); }
});

async function fixture(callback, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'captraw-backup-test-'));
  const state = join(root, 'state');
  const legacy = join(root, 'legacy');
  await mkdir(state); await mkdir(join(legacy, 'v2'), { recursive: true });
  await writeFile(join(root, 'local-password'), 'test-password');
  const manager = new Manager({ environment: 'production', stateDir: state, legacyDir: legacy, jobsDir: join(root, 'jobs'), inputs: { files: join(root, 'files'), runtime: join(root, 'runtime') }, local: { repository: join(legacy, 'v2', 'repository'), passwordFile: join(root, 'local-password') } }, options.runCommand);
  manager.store = new Store(join(state, 'manager.sqlite'));
  manager.ready = true;
  manager.execute = async () => {};
  try { await callback(manager, root); }
  finally { manager.close(); await rm(root, { recursive: true, force: true }); }
}

test('service tokens are required, exact and never accepted with an altered prefix', () => {
  const token = 'a'.repeat(64);
  assert.equal(authenticate('Bearer ' + token, token), true);
  assert.equal(authenticate('Basic ' + token, token), false);
  assert.equal(authenticate('Bearer ' + token + 'a', token), false);
  assert.equal(authenticate(undefined, token), false);
  assert.equal(authenticate('Bearer short', 'short'), false);
});

test('fixed roots reject traversal and identifiers reject paths', () => {
  assert.throws(() => inside(tmpdir(), '../outside'), { code: 'INVALID_PATH' });
  assert.throws(() => inside(join(tmpdir(), 'allowed'), join(tmpdir(), 'outside')), { code: 'INVALID_PATH' });
  assert.equal(validJobId('../../production'), false);
  assert.equal(validSnapshotId('a'.repeat(64)), true);
  assert.equal(validSnapshotId('a'.repeat(8)), false);
});

test('tiered retention settings validate and migrate from keep-all', async () => {
  const settings = { ...DEFAULT_SETTINGS, localRetention: 'tiered' };
  assert.deepEqual(validateSettings(settings), settings);
  assert.throws(() => validateSettings({ ...settings, localRetention: 'days' }), { code: 'INVALID_SETTINGS' });
  assert.throws(() => validateSettings({ ...settings, localDailyDays: 3 }), { code: 'INVALID_SETTINGS' });
  assert.throws(() => validateSettings({ ...settings, intervalMinutes: 1 }), { code: 'INVALID_SETTINGS' });

  const root = await mkdtemp(join(tmpdir(), 'captraw-backup-settings-'));
  const file = join(root, 'state.sqlite');
  try {
    const first = new Store(file);
    first.db.prepare('UPDATE settings SET json=? WHERE id=1').run(JSON.stringify({ enabled: true, intervalMinutes: 60, localRetention: 'keep-all', remoteRetention: 'days', remoteDays: 10 }));
    first.close();
    const migrated = new Store(file);
    try {
      const value = migrated.settings();
      assert.equal(value.cleanupEnabled, true);
      assert.equal(value.localRetention, 'tiered');
      assert.equal(value.localFullDays, 7);
      assert.equal(value.localDailyDays, 30);
      assert.equal(value.localMonthlyMonths, 12);
      assert.equal(value.failedCheckpointDays, 14);
      assert.equal(value.remoteDays, 10);
    } finally { migrated.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

async function checkpoint(manager, id, ageMilliseconds) {
  const directory = join(manager.config.legacyDir, 'v2', 'failed-checkpoints', id);
  await mkdir(directory, { recursive: true });
  const file = join(directory, 'bundle.txt');
  await writeFile(file, 'failed bundle');
  const time = new Date(Date.now() - ageMilliseconds);
  await utimes(file, time, time);
  await utimes(directory, time, time);
  return directory;
}

function resticRetentionMock({ repository, keep, remove }) {
  let pruned = false;
  return async (executable, args) => {
    assert.equal(executable, 'restic');
    if (args[0] === 'snapshots') return JSON.stringify(pruned ? repository.filter((snapshot) => keep.some((item) => item.id === snapshot.id)) : repository);
    if (args[0] === 'forget' && args.includes('--dry-run')) return JSON.stringify([{ host: 'captraw-production', keep, remove }]);
    if (args[0] === 'forget' && args.includes('--prune')) {
      assert.equal(args.includes('--keep-last'), true);
      assert.equal(args[args.indexOf('--keep-within') + 1], '7d');
      assert.equal(args[args.indexOf('--keep-daily') + 1], '30');
      assert.equal(args[args.indexOf('--keep-monthly') + 1], '12');
      pruned = true;
      return '';
    }
    throw new Error('Unexpected restic command: ' + args.join(' '));
  };
}

test('tiered cleanup preserves latest, tombstones pruned snapshots, and removes only old failed checkpoints', async () => {
  const now = Date.now();
  const recentId = '1'.repeat(64);
  const oldId = '2'.repeat(64);
  const keep = [{ id: recentId, time: new Date(now - 1000).toISOString(), tags: [] }];
  const remove = [{ id: oldId, time: new Date(now - 31 * 86400000).toISOString(), tags: [] }];
  const runCommand = resticRetentionMock({ repository: [...keep, ...remove], keep, remove });
  await fixture(async (manager) => {
    manager.store.saveSnapshot({ id: recentId, createdAt: now - 1000, jobId: 'recent', environment: 'production' });
    manager.store.saveSnapshot({ id: oldId, createdAt: now - 31 * 86400000, jobId: 'old', environment: 'production' });
    const oldCheckpoint = await checkpoint(manager, '00000000-0000-4000-8000-000000000001', 15 * 86400000);
    const newCheckpoint = await checkpoint(manager, '00000000-0000-4000-8000-000000000002', 2 * 86400000);
    const preview = await manager.retentionPreview();
    assert.equal(preview.eligible, true);
    assert.equal(preview.snapshots.removeCount, 1);
    assert.equal(preview.failedCheckpoints.removeCount, 1);
    const job = { id: '00000000-0000-4000-8000-000000000003', kind: 'cleanup', repository: 'local', state: 'queued', stage: 'queued', createdAt: now, source: 'manual', actor: 'test', progress: null };
    manager.store.saveJob(job);
    assert.equal(await manager.cleanup(job), 'succeeded');
    assert.equal(manager.store.snapshot(oldId).localMissingAt != null, true);
    assert.equal(manager.store.snapshot(recentId).localMissingAt, undefined);
    await assert.rejects(readFile(join(oldCheckpoint, 'bundle.txt')));
    assert.equal(await readFile(join(newCheckpoint, 'bundle.txt'), 'utf8'), 'failed bundle');
  }, { runCommand });
});

test('cleanup pauses when the latest managed snapshot is stale', async () => {
  const oldId = '3'.repeat(64);
  let destructive = false;
  const runCommand = async (executable, args) => {
    assert.equal(executable, 'restic');
    if (args[0] === 'snapshots') return JSON.stringify([{ id: oldId, time: new Date().toISOString(), tags: [] }]);
    if (args[0] === 'forget') assert.equal(args.includes('--dry-run'), true);
    if (args[0] === 'forget' && !args.includes('--dry-run')) destructive = true;
    return JSON.stringify([{ host: 'captraw-production', keep: [], remove: [{ id: oldId, time: new Date().toISOString(), tags: [] }] }]);
  };
  await fixture(async (manager) => {
    manager.store.saveSnapshot({ id: oldId, createdAt: Date.now() - 25 * 60 * 60 * 1000, jobId: 'old', environment: 'production' });
    const preview = await manager.retentionPreview();
    assert.equal(preview.eligible, false);
    assert.equal(preview.freshness.reason, 'STALE_LOCAL_SNAPSHOT');
    const job = { id: '00000000-0000-4000-8000-000000000004', kind: 'cleanup', repository: 'local', state: 'queued', stage: 'queued', createdAt: Date.now(), source: 'manual', actor: 'test', progress: null };
    manager.store.saveJob(job);
    assert.equal(await manager.cleanup(job), 'succeeded');
    assert.equal(job.cleanup.skipped, true);
    assert.equal(destructive, false);
  }, { runCommand });
});

test('persistent lease prevents concurrent managers and restart marks interrupted jobs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'captraw-backup-store-'));
  const file = join(root, 'state.sqlite');
  const first = new Store(file);
  try {
    assert.throws(() => new Store(file), { code: 'INSTANCE_RUNNING' });
    first.saveJob({ id: 'initial', kind: 'backup', state: 'running', createdAt: Date.now() });
  } finally { first.close(); }
  const second = new Store(file);
  try { assert.equal(second.job('initial').state, 'interrupted'); }
  finally { second.close(); await rm(root, { recursive: true, force: true }); }
});

test('restart preserves an unsnapshotted dump while removing derived export work', async () => fixture(async (manager) => {
  const backupId = '00000000-0000-4000-8000-000000000001';
  const exportId = '00000000-0000-4000-8000-000000000002';
  for (const [id, kind] of [[backupId, 'backup'], [exportId, 'export']]) {
    manager.store.saveJob({ id, kind, state: 'interrupted', createdAt: Date.now() });
    await mkdir(join(manager.config.stateDir, 'jobs', id), { recursive: true });
    await writeFile(join(manager.config.stateDir, 'jobs', id, 'private-input'), kind);
  }
  await manager.reconcileWorkspaces();
  assert.equal(await readFile(join(manager.config.legacyDir, 'v2', 'failed-checkpoints', backupId, 'private-input'), 'utf8'), 'backup');
  await assert.rejects(readFile(join(manager.config.stateDir, 'jobs', exportId, 'private-input')), { code: 'ENOENT' });
  await assert.rejects(readFile(join(manager.config.stateDir, 'jobs', backupId, 'private-input')), { code: 'ENOENT' });
}));

test('inventory detects corruption and traversal before restore', async () => {
  const root = await mkdtemp(join(tmpdir(), 'captraw-backup-inventory-'));
  try {
    await writeFile(join(root, 'file'), 'database');
    const entries = await inventory(root);
    await verifyInventory(root, entries);
    await writeFile(join(root, 'file'), 'corrupt!');
    await assert.rejects(verifyInventory(root, entries), { code: 'CHECKSUM_FAILED' });
    await assert.rejects(verifyInventory(root, [{ path: '../escape', size: 0, sha256: 'a'.repeat(64) }]), { code: 'INVALID_PATH' });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('backup inputs reject symlinks instead of reading outside read-only mounts', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'captraw-backup-link-'));
  try {
    await writeFile(join(root, 'secret'), 'private');
    try { await symlink(join(root, 'secret'), join(root, 'link')); }
    catch (error) { if (error.code === 'EPERM') { t.skip('Windows symlink privilege unavailable'); return; } throw error; }
    await assert.rejects(copyTree(join(root, 'link'), join(root, 'copy')), { code: 'UNSAFE_FILE' });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('manual and scheduled requests cannot overlap, and export passwords are not job metadata', async () => fixture(async (manager) => {
  const snapshotId = 'a'.repeat(64);
  manager.store.saveSnapshot({ id: snapshotId, createdAt: Date.now(), jobId: 'prior' });
  const password = 'export-secret-value-not-persisted';
  const job = manager.enqueue({ kind: 'export', snapshotId, encryptionPassword: password });
  assert.equal(validJobId(job.id), true);
  assert.equal(JSON.stringify(manager.history()).includes(password), false);
  assert.throws(() => manager.enqueue({ kind: 'backup', source: 'schedule' }), { code: 'BUSY' });
}));

test('scheduled cleanup runs before the next backup when due', async () => fixture(async (manager) => {
  manager.nextAt = 0;
  manager.nextCleanupAt = 0;
  manager.schedule();
  assert.equal(manager.active?.kind, 'cleanup');
  assert.equal(manager.active?.source, 'schedule');
}));

test('cleanup requires an explicit destructive confirmation', async () => fixture(async (manager) => {
  assert.throws(() => manager.enqueue({ kind: 'cleanup' }), { code: 'CONFIRMATION_REQUIRED' });
}));

test('offsite restore cannot silently fall back to local storage', async () => fixture(async (manager) => {
  const snapshotId = 'a'.repeat(64);
  manager.store.saveSnapshot({ id: snapshotId, createdAt: Date.now(), jobId: 'prior' });
  assert.throws(() => manager.enqueue({ kind: 'restore-rehearsal', snapshotId, repository: 'remote', confirmation: 'REHEARSAL' }), { code: 'REMOTE_NOT_CONFIGURED' });
  assert.throws(() => manager.enqueue({ kind: 'restore-rehearsal', snapshotId, repository: 'local', confirmation: 'PRODUCTION' }), { code: 'CONFIRMATION_REQUIRED' });
}));

test('remote credentials are stored privately and never echoed by status/history', async () => fixture(async (manager, root) => {
  const key = 'test-unique-access-key';
  const secret = 'test-unique-secret-key';
  const password = 'test-unique-backup-password';
  const result = await manager.configureRemote({ endpoint: 'https://backup.example/', bucket: 'backup-bucket', region: 'auto', prefix: 'production', accessKey: key, secretKey: secret, encryptionPassword: password });
  assert.equal(result.ready, false);
  const output = JSON.stringify([await manager.status(), manager.history()]);
  for (const value of [key, secret, password]) assert.equal(output.includes(value), false);
  assert.equal((await readFile(join(root, 'state', 'secrets', 'remote-password'), 'utf8')), password);
  await assert.rejects(manager.configureMedia({ endpoint: 'https://backup.example/', bucket: 'backup-bucket', prefix: '', accessKey: 'read', secretKey: 'only', confirmation: 'READ_ONLY_SOURCE' }), { code: 'BUCKET_NOT_INDEPENDENT' });
}));

test('media source requires explicit read-only confirmation and blocks config injection', async () => fixture(async (manager) => {
  const value = { endpoint: 'https://media.example/', bucket: 'media-bucket', prefix: 'files', accessKey: 'read', secretKey: 'only' };
  await assert.rejects(manager.configureMedia(value), { code: 'CONFIRMATION_REQUIRED' });
  await assert.rejects(manager.configureMedia({ ...value, confirmation: 'READ_ONLY_SOURCE', secretKey: 'injected\nendpoint = bad' }), { code: 'INVALID_SETTINGS' });
  const result = await manager.configureMedia({ ...value, confirmation: 'READ_ONLY_SOURCE' });
  assert.equal(result.verified, false);
}));

test('plain HTTP storage is accepted only for the exact configured nonproduction test origin', async () => fixture(async (manager) => {
  const input = { endpoint: 'http://backup-tests-s3:9000/', bucket: 'test-bucket', region: 'us-east-1', prefix: '', accessKey: 'test', secretKey: 'test', encryptionPassword: 'test-backup-password' };
  manager.config.testStorageEndpoint = 'http://backup-tests-s3:9000';
  await assert.rejects(manager.configureRemote(input), { code: 'INVALID_SETTINGS' });
  manager.config.environment = 'development';
  assert.equal((await manager.configureRemote(input)).configured, true);
  await assert.rejects(manager.configureRemote({ ...input, endpoint: 'http://another-test:9000/' }), { code: 'INVALID_SETTINGS' });
}));

test('legacy backups are listed read-only and are not enrolled into new snapshot operations', async () => fixture(async (manager, root) => {
  const path = join(root, 'legacy', 'protected.sql.gz');
  await writeFile(path, 'legacy-bytes');
  const before = await fileHash(path);
  const status = await manager.status();
  assert.equal(status.legacy.files[0].readOnly, true);
  assert.equal(status.legacy.count, 1);
  assert.equal(await fileHash(path), before);
  assert.throws(() => manager.enqueue({ kind: 'restore-rehearsal', snapshotId: 'protected.sql.gz', confirmation: 'REHEARSAL' }), { code: 'UNKNOWN_SNAPSHOT' });
}));

test('command output can be streamed without retaining large progress logs', async () => {
  let count = 0;
  const output = await command(process.execPath, ['-e', 'console.log("status");console.log("next")'], { capture: false, onLine: () => count++ });
  assert.equal(output, '');
  assert.equal(count, 2);
});
