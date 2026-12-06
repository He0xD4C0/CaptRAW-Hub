/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, readdir, stat, lstat, unlink, rm, rename } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { Store, validateSettings } from './store.mjs';
import { OperationError, atomicJson, command, copyTree, fileHash, inside, inventory, readSecret, validJobId, validSnapshotId, verifyInventory } from './util.mjs';

export class Manager {
  constructor(config, runCommand = command) {
    this.config = config;
    this.runCommand = runCommand;
    this.ready = false;
    this.remoteReady = false;
    this.active = null;
    this.previewing = false;
    this.startedAt = Date.now();
    this.nextAt = Date.now();
    this.nextCleanupAt = null;
    this.releaseCache = null;
  }

  async initialize() {
    const c = this.config;
    if (!['production', 'development', 'rehearsal'].includes(c.environment)) throw new OperationError('INVALID_CONFIGURATION', 'An explicit backup environment is required.');
    if (!c.stateDir || !c.local?.repository || !c.local?.passwordFile || !c.jobsDir || !c.legacyDir || !c.inputs?.files || !c.inputs?.runtime) throw new OperationError('INVALID_CONFIGURATION', 'Backup storage and input paths are required.');
    const localRepo = resolve(c.local.repository);
    if (!localRepo.startsWith(resolve(c.legacyDir, 'v2') + sep)) throw new OperationError('INVALID_CONFIGURATION', 'The new repository must be inside legacyDir/v2 and separate from original dumps.');
    await mkdir(c.stateDir, { recursive: true });
    await mkdir(c.jobsDir, { recursive: true });
    this.store = new Store(join(c.stateDir, 'manager.sqlite'));
    try { c.remote = JSON.parse(await readFile(join(c.stateDir, 'secrets', 'remote.json'), 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    try { c.media = JSON.parse(await readFile(join(c.stateDir, 'secrets', 'media.json'), 'utf8')); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    await mkdir(join(c.stateDir, 'jobs'), { recursive: true });
    await mkdir(join(c.stateDir, 'exports'), { recursive: true });
    await this.reconcileWorkspaces();
    await this.ensureRepository('local');
    const maintenance = this.store.maintenance();
    this.nextCleanupAt = this.store.settings().cleanupEnabled ? (maintenance.nextCleanupAt ?? Date.now()) : null;
    this.ready = true;
    this.timer = setInterval(() => { void this.cleanupExports().then(() => this.schedule()).catch(() => {}); }, 10000);
    this.timer.unref();
    await this.schedule();
  }

  async environment(target) {
    const repo = this.config[target];
    if (!repo) throw new OperationError('REMOTE_NOT_CONFIGURED', 'The offsite backup repository is not configured.', 503);
    const env = { RESTIC_REPOSITORY: repo.repository, RESTIC_PASSWORD_FILE: repo.passwordFile, RESTIC_CACHE_DIR: join(this.config.stateDir, 'cache', target) };
    if (repo.environmentFile) {
      const input = JSON.parse(await readFile(repo.environmentFile, 'utf8'));
      for (const [key, value] of Object.entries(input)) {
        if (!/^(AWS_[A-Z0-9_]+|AZURE_[A-Z0-9_]+|GOOGLE_APPLICATION_CREDENTIALS|B2_ACCOUNT_ID|B2_ACCOUNT_KEY)$/.test(key) || typeof value !== 'string') throw new OperationError('INVALID_CONFIGURATION', 'Repository credential environment contains an unsupported field.');
        env[key] = value;
      }
    }
    await readSecret(repo.passwordFile);
    return env;
  }

  async quarantineWork(id) {
    const work = inside(join(this.config.stateDir, 'jobs'), id);
    if (!await lstat(work).catch(() => null)) return;
    const quarantine = join(this.config.legacyDir, 'v2', 'failed-checkpoints');
    await mkdir(quarantine, { recursive: true });
    const destination = inside(quarantine, id);
    try { await rename(work, destination); }
    catch (error) {
      if (error.code !== 'EXDEV') throw error;
      await copyTree(work, destination);
      await rm(work, { recursive: true });
    }
  }

  async reconcileWorkspaces() {
    for (const name of await readdir(join(this.config.stateDir, 'jobs'))) {
      if (!validJobId(name)) continue;
      const job = this.store.job(name);
      if (!job || (job.kind === 'backup' && !job.snapshotId)) await this.quarantineWork(name);
      else await rm(inside(join(this.config.stateDir, 'jobs'), name), { recursive: true, force: true });
    }
  }

  async ensureRepository(target) {
    const env = await this.environment(target);
    if (target === 'local') {
      await mkdir(this.config.local.repository, { recursive: true });
      try { await lstat(join(this.config.local.repository, 'config')); }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        const existing = await readdir(this.config.local.repository);
        if (existing.length) throw new OperationError('REPOSITORY_NOT_EMPTY', 'Refusing to initialize a nonempty local repository.');
        await command('restic', ['init', '--repository-version', '2'], { env });
      }
    }
    try { await command('restic', ['cat', 'config'], { env, timeout: 60000 }); }
    catch (error) {
      if (target !== 'remote' || this.config.remote?.initialize !== true) throw error;
      await command('restic', ['init', '--repository-version', '2'], { env, timeout: 60000 });
    }
    if (target === 'remote') this.remoteReady = true;
    return env;
  }

  async configureRemote(value) {
    if (this.active) throw new OperationError('BUSY', 'Repository configuration cannot change during a running job.', 409);
    let endpoint;
    try { endpoint = new URL(value.endpoint); } catch { throw new OperationError('INVALID_SETTINGS', 'Enter a valid object storage endpoint.'); }
    const testEndpoint = this.config.environment !== 'production' && this.config.testStorageEndpoint === endpoint.origin;
    if ((!testEndpoint && endpoint.protocol !== 'https:') || !['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/') throw new OperationError('INVALID_SETTINGS', 'Object storage requires an HTTPS endpoint without credentials or a path.');
    if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(value.bucket) || !/^[A-Za-z0-9_-]{1,64}$/.test(value.region)) throw new OperationError('INVALID_SETTINGS', 'The bucket or region is invalid.');
    if (typeof value.prefix !== 'string' || !/^[A-Za-z0-9/_-]{0,128}$/.test(value.prefix) || value.prefix.split('/').some((part) => part === '..')) throw new OperationError('INVALID_SETTINGS', 'The repository prefix is invalid.');
    if (this.config.media?.display?.endpoint === endpoint.origin && this.config.media?.display?.bucket === value.bucket) throw new OperationError('BUCKET_NOT_INDEPENDENT', 'The backup destination must use a different bucket from production media.');
    for (const key of ['accessKey', 'secretKey', 'encryptionPassword']) if (typeof value[key] !== 'string' || value[key].length < (key === 'encryptionPassword' ? 16 : 1) || value[key].length > 1024) throw new OperationError('INVALID_SETTINGS', 'Repository credentials and a password of at least16characters are required.');
    const directory = join(this.config.stateDir, 'secrets');
    await mkdir(directory, { recursive: true });
    const passwordFile = join(directory, 'remote-password');
    const environmentFile = join(directory, 'remote-environment.json');
    await atomicJson(environmentFile, { AWS_ACCESS_KEY_ID: value.accessKey, AWS_SECRET_ACCESS_KEY: value.secretKey, AWS_DEFAULT_REGION: value.region });
    await import('node:fs/promises').then(({ writeFile }) => writeFile(passwordFile, value.encryptionPassword, { mode: 0o600 }));
    const remote = { repository: 's3:' + endpoint.origin + '/' + value.bucket + '/' + value.prefix.replace(/^\/+|\/+$/g, ''), passwordFile, environmentFile, initialize: value.initialize === true, display: { endpoint: endpoint.origin, bucket: value.bucket, prefix: value.prefix, region: value.region } };
    await atomicJson(join(directory, 'remote.json'), remote);
    this.config.remote = remote;
    this.remoteReady = false;
    return { configured: true, ready: false, ...remote.display };
  }

  async configureMedia(value) {
    if (this.active) throw new OperationError('BUSY', 'Media configuration cannot change during a running job.', 409);
    let endpoint;
    try { endpoint = new URL(value.endpoint); } catch { throw new OperationError('INVALID_SETTINGS', 'Enter a valid source object storage endpoint.'); }
    const testEndpoint = this.config.environment !== 'production' && this.config.testStorageEndpoint === endpoint.origin;
    if ((!testEndpoint && endpoint.protocol !== 'https:') || !['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/') throw new OperationError('INVALID_SETTINGS', 'Media source requires an HTTPS endpoint without credentials or a path.');
    if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(value.bucket) || typeof value.prefix !== 'string' || !/^[A-Za-z0-9/_-]{0,128}$/.test(value.prefix)) throw new OperationError('INVALID_SETTINGS', 'The media bucket or prefix is invalid.');
    for (const key of ['accessKey', 'secretKey']) if (typeof value[key] !== 'string' || value[key].length < 1 || value[key].length > 1024 || /[\r\n]/.test(value[key])) throw new OperationError('INVALID_SETTINGS', 'Provide a separate list/get-only media credential.');
    if (value.confirmation !== 'READ_ONLY_SOURCE') throw new OperationError('CONFIRMATION_REQUIRED', 'Confirm the source credential has only list/get permissions.');
    if (this.config.remote?.display?.endpoint === endpoint.origin && this.config.remote?.display?.bucket === value.bucket) throw new OperationError('BUCKET_NOT_INDEPENDENT', 'Media and backup destinations must use independent buckets.');
    const directory = join(this.config.stateDir, 'secrets');
    await mkdir(directory, { recursive: true });
    const configFile = join(directory, 'rclone.conf');
    const content = '[media]\ntype = s3\nprovider = ' + (testEndpoint ? 'Other' : 'Cloudflare') + '\nregion = ' + (testEndpoint ? 'us-east-1' : 'auto') + '\nforce_path_style = true\nendpoint = ' + endpoint.origin + '\naccess_key_id = ' + value.accessKey + '\nsecret_access_key = ' + value.secretKey + '\n';
    await import('node:fs/promises').then(({ writeFile }) => writeFile(configFile, content, { mode: 0o600 }));
    const media = { remote: 'media:' + value.bucket + '/' + value.prefix.replace(/^\/+|\/+$/g, ''), configFile, display: { endpoint: endpoint.origin, bucket: value.bucket, prefix: value.prefix } };
    await atomicJson(join(directory, 'media.json'), media);
    this.config.media = media;
    return { configured: true, verified: false, ...media.display };
  }

  async legacy() {
    const names = (await readdir(this.config.legacyDir)).filter((name) => name.endsWith('.sql.gz')).sort().reverse();
    const rows = [];
    for (const name of names.slice(0, 500)) {
      const item = await lstat(inside(this.config.legacyDir, name));
      if (item.isFile()) rows.push({ name, bytes: item.size, modifiedAt: item.mtimeMs, readOnly: true });
    }
    return { count: names.length, readOnly: true, files: rows };
  }

  async release() {
    if (!this.config.inputs.release) return { complete: false, reason: 'RELEASE_ARCHIVE_MISSING' };
    try {
      const path = join(this.config.inputs.release, 'release.json');
      const metadata = await stat(path);
      if (this.releaseCache?.mtime === metadata.mtimeMs) return this.releaseCache.value;
      const value = JSON.parse(await readFile(path, 'utf8'));
      if (value.schema !== 1 || !/^sha256:[0-9a-f]{64}$/.test(value.imageId) || value.imageFile !== 'image.tar' || value.sourceFile !== 'source.tar.gz') throw new Error('Invalid release manifest');
      for (const [name, expected] of [[value.imageFile, value.imageSha256], [value.sourceFile, value.sourceSha256]]) {
        if (!/^[0-9a-f]{64}$/.test(expected) || await fileHash(join(this.config.inputs.release, name)) !== expected) throw new Error('Release checksum mismatch');
      }
      const result = { complete: true, imageId: value.imageId, version: String(value.version), imageSha256: value.imageSha256, sourceSha256: value.sourceSha256 };
      this.releaseCache = { mtime: metadata.mtimeMs, value: result };
      return result;
    } catch { return { complete: false, reason: 'RELEASE_ARCHIVE_MISSING_OR_INVALID' }; }
  }

  async status() {
    const settings = this.store.settings();
    const jobs = this.store.jobs();
    const last = jobs.find((job) => job.kind === 'backup' && ['succeeded', 'partial'].includes(job.state));
    const lastCleanup = jobs.find((job) => job.kind === 'cleanup');
    const maintenance = this.store.maintenance();
    return {
      schema: 1, environment: this.config.environment, startedAt: this.startedAt,
      testStorageEndpoint: this.config.environment !== 'production' ? (this.config.testStorageEndpoint ?? null) : null,
      local: { ready: this.ready, retention: settings.localRetention },
      remote: { configured: !!this.config.remote, ready: this.remoteReady, reason: this.config.remote ? (this.remoteReady ? null : 'NOT_VERIFIED') : 'NOT_CONFIGURED', ...this.config.remote?.display },
      media: { configured: !!this.config.media, ready: this.store.snapshots(1)[0]?.mediaComplete ?? false, ...this.config.media?.display },
      runner: { configured: !!this.config.runner, publicUrl: this.config.runner?.publicUrl ?? null },
      release: await this.release(), settings,
      cleanup: { enabled: settings.cleanupEnabled, nextAt: this.nextCleanupAt, lastRunAt: lastCleanup?.finishedAt ?? maintenance.lastCleanupAt ?? null, lastResult: lastCleanup?.cleanup ?? maintenance.lastResult ?? null },
      activeJob: this.active, lastSuccessAt: last?.finishedAt ?? null, nextAt: settings.enabled ? this.nextAt : null,
      legacy: await this.legacy(),
    };
  }

  publicJob(job) {
    if (!job) return null;
    const { directory, exportPath, ...result } = job;
    return { ...result, exportAvailable: !!exportPath && job.state === 'succeeded' && job.exportExpiresAt > Date.now() };
  }

  history() { return { jobs: this.store.jobs().map((job) => this.publicJob(job)), snapshots: this.store.snapshots().map(({ bundlePath, mediaPath, releasePath, ...row }) => row) }; }

  async schedule() {
    if (!this.ready || this.active || this.previewing) return;
    const settings = this.store.settings();
    if (settings.cleanupEnabled && this.nextCleanupAt != null && Date.now() >= this.nextCleanupAt) {
      this.nextCleanupAt = Date.now() + 60000;
      this.enqueue({ kind: 'cleanup', source: 'schedule', confirmation: 'DELETE_EXPIRED' });
      return;
    }
    if (!settings.enabled || Date.now() < this.nextAt) return;
    this.nextAt = Date.now() + settings.intervalMinutes * 60000;
    this.enqueue({ kind: 'backup', source: 'schedule' });
  }

  enqueue(request, actor = 'internal') {
    if (!this.ready) throw new OperationError('NOT_READY', 'The local backup repository is not ready.', 503);
    if (!['backup', 'check', 'export', 'restore-rehearsal', 'cleanup'].includes(request.kind)) throw new OperationError('INVALID_JOB', 'Unsupported backup operation.');
    if (this.active || this.previewing) throw new OperationError('BUSY', 'Another backup operation is running.', 409);
    if (!['backup', 'check', 'cleanup'].includes(request.kind)) {
      if (!validSnapshotId(request.snapshotId) || !this.store.snapshot(request.snapshotId)) throw new OperationError('UNKNOWN_SNAPSHOT', 'Choose an existing managed snapshot.');
    }
    if (request.kind === 'check' && request.snapshotId && (!validSnapshotId(request.snapshotId) || !this.store.snapshot(request.snapshotId))) throw new OperationError('UNKNOWN_SNAPSHOT', 'Choose an existing managed snapshot.');
    if (request.kind === 'cleanup' && request.confirmation !== 'DELETE_EXPIRED') throw new OperationError('CONFIRMATION_REQUIRED', 'Explicit cleanup confirmation is required.');
    const repository = request.kind === 'cleanup' ? 'local' : (request.repository ?? 'local');
    if (!['local', 'remote'].includes(repository)) throw new OperationError('INVALID_REPOSITORY', 'Choose the local or remote repository.');
    if (repository === 'remote' && !this.config.remote) throw new OperationError('REMOTE_NOT_CONFIGURED', 'Offsite storage is not configured.', 503);
    if (repository === 'remote' && request.snapshotId && !this.store.snapshot(request.snapshotId)?.remoteId) throw new OperationError('REMOTE_SNAPSHOT_MISSING', 'This snapshot has not been copied to offsite storage.');
    if (request.snapshotId && repository === 'local' && this.store.snapshot(request.snapshotId)?.localMissingAt) throw new OperationError('LOCAL_SNAPSHOT_MISSING', 'The selected local snapshot has expired.');
    if (request.kind === 'export' && (typeof request.encryptionPassword !== 'string' || request.encryptionPassword.length < 16 || request.encryptionPassword.length > 1024)) throw new OperationError('EXPORT_PASSWORD_REQUIRED', 'An export password of at least16characters is required.');
    if (request.kind === 'restore-rehearsal' && request.confirmation !== 'REHEARSAL') throw new OperationError('CONFIRMATION_REQUIRED', 'Explicit rehearsal confirmation is required.');
    const job = { id: randomUUID(), kind: request.kind, repository, snapshotId: request.snapshotId ?? null, state: 'queued', stage: 'queued', createdAt: Date.now(), source: request.source === 'schedule' ? 'schedule' : 'manual', actor: String(actor).slice(0, 128), progress: null };
    this.store.saveJob(job);
    this.active = this.publicJob(job);
    queueMicrotask(() => { void this.execute(job, request.kind === 'export' ? request.encryptionPassword : null); });
    return this.publicJob(job);
  }

  setSettings(value) {
    if (this.active || this.previewing) throw new OperationError('BUSY', 'Backup settings cannot change during a running job.', 409);
    const settings = this.store.setSettings(value);
    this.nextAt = Date.now() + settings.intervalMinutes * 60000;
    this.nextCleanupAt = settings.cleanupEnabled ? Date.now() : null;
    return settings;
  }

  update(job, values) { Object.assign(job, values); this.store.saveJob(job); this.active = this.publicJob(job); }
  progress(job, line) {
    try {
      const start = line.indexOf('{');
      if (start < 0) return;
      const event = JSON.parse(line.slice(start));
      if (event.message_type === 'status') this.update(job, { progress: { percent: event.percent_done ?? null, bytesDone: event.bytes_done ?? 0, totalBytes: event.total_bytes ?? 0 } });
    } catch {}
  }

  async profile(job, target, action, sources = []) {
    const config = { version: '1', backup: { repository: this.config[target].repository, 'password-file': this.config[target].passwordFile, lock: join(this.config.stateDir, 'profile.lock'), backup: { source: sources, host: 'captraw-' + this.config.environment, tag: ['captraw-' + this.config.environment, 'batch-' + job.id], json: true, 'read-concurrency': 1 }, check: { 'read-data': true } } };
    const path = join(this.config.stateDir, 'jobs', job.id, 'profile-' + target + '.json');
    await atomicJson(path, config);
    await command('resticprofile', ['--config', path, '--name', 'backup', action], { env: await this.environment(target), onLine: (line) => this.progress(job, line), capture: false, timeout: 6 * 60 * 60 * 1000 });
  }

  async databaseEnvironment() {
    const pg = this.config.postgres;
    if (!pg || !pg.host || !pg.database || !pg.user || !Number.isInteger(pg.port)) throw new OperationError('INVALID_CONFIGURATION', 'PostgreSQL backup connection is not configured.');
    return { PGHOST: pg.host, PGPORT: String(pg.port), PGDATABASE: pg.database, PGUSER: pg.user, PGPASSWORD: await readSecret(pg.passwordFile), PGCONNECT_TIMEOUT: '15' };
  }

  async backup(job) {
    const bundle = join(this.config.stateDir, 'jobs', job.id, 'bundle');
    await mkdir(bundle, { recursive: true });
    this.update(job, { stage: 'postgres' });
    const env = await this.databaseEnvironment();
    await command('pg_dump', ['--format=custom', '--compress=0', '--file', join(bundle, 'postgres.dump')], { env, capture: false });
    await command('pg_restore', ['--list', join(bundle, 'postgres.dump')], { capture: false });
    const counts = JSON.parse(await command('psql', ['-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', 'SELECT json_build_object(\'users\',(SELECT count(*) FROM "user"),\'notes\',(SELECT count(*) FROM note),\'files\',(SELECT count(*) FROM drive_file),\'migrations\',(SELECT count(*) FROM migrations))'], { env }));
    this.update(job, { stage: 'redis' });
    const redis = this.config.redis;
    if (!redis?.host || !Number.isInteger(redis.port)) throw new OperationError('INVALID_CONFIGURATION', 'Redis backup connection is not configured.');
    const redisArgs = ['-h', redis.host, '-p', String(redis.port)];
    if (redis.user) redisArgs.push('--user', redis.user);
    const redisEnv = redis.passwordFile ? { REDISCLI_AUTH: await readSecret(redis.passwordFile) } : {};
    await command('redis-cli', [...redisArgs, '--rdb', join(bundle, 'redis.rdb')], { env: redisEnv, capture: false });
    await command('redis-check-rdb', [join(bundle, 'redis.rdb')], { capture: false });
    this.update(job, { stage: 'files' });
    await copyTree(this.config.inputs.files, join(bundle, 'files'));
    await copyTree(this.config.inputs.runtime, join(bundle, 'runtime'));
    const managerSecrets = join(this.config.stateDir, 'secrets');
    if (await lstat(managerSecrets).then((value) => value.isDirectory()).catch(() => false)) await copyTree(managerSecrets, join(bundle, 'runtime', 'backup-settings'));
    const release = await this.release();
    let mediaPath = null;
    let mediaError = null;
    if (this.config.media) {
      this.update(job, { stage: 'media' });
      mediaPath = join(this.config.stateDir, 'media');
      await mkdir(mediaPath, { recursive: true });
      try {
        await command('rclone', ['copy', this.config.media.remote, mediaPath, '--config', this.config.media.configFile, '--immutable', '--checksum', '--transfers', '2', '--checkers', '2', '--stats', '0'], { capture: false, timeout: 6 * 60 * 60 * 1000 });
      } catch (error) { mediaError = error.code ?? 'MEDIA_BACKUP_FAILED'; }
    }
    const manifest = { schema: 1, batchId: job.id, environment: this.config.environment, capturedAt: Date.now(), counts, countsAreAdvisory: true, release, media: { configured: !!this.config.media, complete: !!this.config.media && !mediaError, error: mediaError, inventory: mediaPath ? await inventory(mediaPath) : [] }, files: await inventory(bundle) };
    await atomicJson(join(bundle, 'manifest.json'), manifest);
    const sources = [bundle];
    if (mediaPath) sources.push(mediaPath);
    if (release.complete) sources.push(this.config.inputs.release);
    this.update(job, { stage: 'local' });
    await this.profile(job, 'local', 'backup', sources);
    const snapshots = JSON.parse(await command('restic', ['snapshots', '--json', '--tag', 'batch-' + job.id], { env: await this.environment('local') }));
    const snapshot = snapshots.at(-1);
    if (!validSnapshotId(snapshot?.id)) throw new OperationError('SNAPSHOT_NOT_FOUND', 'Backup completed without a verifiable snapshot.');
    const record = { id: snapshot.id, jobId: job.id, createdAt: Date.now(), environment: this.config.environment, bundlePath: bundle, mediaPath, releasePath: release.complete ? this.config.inputs.release : null, releaseComplete: release.complete, mediaComplete: manifest.media.complete, offsite: false, counts, checkedAt: null, rehearsedAt: null };
    this.store.saveSnapshot(record);
    this.update(job, { snapshotId: record.id, stage: 'remote' });
    if (this.config.remote) {
      try {
        await this.ensureRepository('remote');
        await this.profile(job, 'remote', 'backup', sources);
        record.offsite = true;
        const remoteSnapshots = JSON.parse(await command('restic', ['snapshots', '--json', '--tag', 'batch-' + job.id], { env: await this.environment('remote') }));
        record.remoteId = remoteSnapshots.at(-1)?.id ?? null;
        this.store.saveSnapshot(record);
        const settings = this.store.settings();
        if (settings.remoteRetention === 'days') await command('restic', ['forget', '--tag', 'captraw-' + this.config.environment, '--group-by', 'host', '--keep-within', settings.remoteDays + 'd', '--prune'], { env: await this.environment('remote'), capture: false });
      } catch (error) {
        this.remoteReady = false;
        this.update(job, { remoteError: error.code ?? 'REMOTE_BACKUP_FAILED' });
        return 'partial';
      }
    }
    return !manifest.media.complete || !release.complete ? 'partial' : 'succeeded';
  }

  async treeSummary(path) {
    let bytes = 0;
    let newestAt = 0;
    let unsafe = false;
    const visit = async (current) => {
      const metadata = await lstat(current);
      if (metadata.isSymbolicLink() || (!metadata.isDirectory() && !metadata.isFile())) {
        unsafe = true;
        return;
      }
      newestAt = Math.max(newestAt, metadata.mtimeMs);
      if (metadata.isFile()) {
        bytes += metadata.size;
        return;
      }
      for (const name of await readdir(current)) await visit(inside(current, name));
    };
    await visit(path);
    return { bytes, newestAt, unsafe };
  }

  retentionArgs(settings, dryRun) {
    const args = ['forget'];
    if (dryRun) args.push('--dry-run');
    args.push(
      '--json',
      '--tag', 'captraw-' + this.config.environment,
      '--group-by', 'host',
      '--keep-last', '1',
      '--keep-within', settings.localFullDays + 'd',
      '--keep-daily', String(settings.localDailyDays),
      '--keep-monthly', String(settings.localMonthlyMonths),
    );
    if (!dryRun) args.push('--prune');
    return args;
  }

  async reconcileLocalSnapshots(env) {
    const snapshots = JSON.parse(await this.runCommand('restic', ['snapshots', '--json', '--tag', 'captraw-' + this.config.environment], { env, timeout: 30 * 60 * 1000 }));
    const present = new Set(snapshots.map((snapshot) => snapshot.id));
    const missingAt = Date.now();
    for (const snapshot of this.store.snapshots(null)) {
      if (!snapshot.localMissingAt && !present.has(snapshot.id)) this.store.saveSnapshot({ ...snapshot, localMissingAt: missingAt });
    }
    return snapshots;
  }

  async retentionPreview(value = {}, allowActive = false) {
    if (!allowActive && (this.active || this.previewing)) throw new OperationError('BUSY', 'Another backup operation is running.', 409);
    if (!allowActive) this.previewing = true;
    try {
      const policy = validateSettings({ ...this.store.settings(), ...value });
      const env = await this.environment('local');
      const repositorySnapshots = JSON.parse(await this.runCommand('restic', ['snapshots', '--json', '--tag', 'captraw-' + this.config.environment], { env, timeout: 30 * 60 * 1000 }));
      const repositoryIds = new Set(repositorySnapshots.map((snapshot) => snapshot.id));
      const latestManaged = this.store.snapshots(null).find((snapshot) => !snapshot.localMissingAt && repositoryIds.has(snapshot.id)) ?? null;
      const age = latestManaged ? Date.now() - latestManaged.createdAt : null;
      let freshnessReason = null;
      if (!policy.cleanupEnabled) freshnessReason = 'CLEANUP_DISABLED';
      else if (!latestManaged) freshnessReason = 'NO_LOCAL_SNAPSHOT';
      else if (age > 24 * 60 * 60 * 1000) freshnessReason = 'STALE_LOCAL_SNAPSHOT';
      const freshnessEligible = freshnessReason == null;
      let keep = repositorySnapshots;
      let remove = [];
      if (policy.localRetention === 'tiered') {
        const groups = JSON.parse(await this.runCommand('restic', this.retentionArgs(policy, true), { env, timeout: 30 * 60 * 1000 }));
        keep = groups.flatMap((group) => group.keep ?? []);
        remove = groups.flatMap((group) => group.remove ?? []);
      }
      const checkpointRoot = join(this.config.legacyDir, 'v2', 'failed-checkpoints');
      const checkpoints = [];
      for (const name of await readdir(checkpointRoot).catch(() => [])) {
        if (!validJobId(name)) continue;
        const path = inside(checkpointRoot, name);
        const summary = await this.treeSummary(path);
        const oldEnough = Date.now() - summary.newestAt >= policy.failedCheckpointDays * 24 * 60 * 60 * 1000;
        const newerSnapshot = latestManaged != null && latestManaged.createdAt > summary.newestAt;
        const eligible = freshnessEligible && oldEnough && newerSnapshot && !summary.unsafe;
        let reason = null;
        if (!freshnessEligible) reason = freshnessReason;
        else if (summary.unsafe) reason = 'UNSAFE_CHECKPOINT';
        else if (!oldEnough) reason = 'CHECKPOINT_NOT_OLD_ENOUGH';
        else if (!newerSnapshot) reason = 'NEWER_SNAPSHOT_REQUIRED';
        checkpoints.push({ id: name, bytes: summary.bytes, newestAt: summary.newestAt, eligible, reason });
      }
      return {
        schema: 1,
        generatedAt: Date.now(),
        eligible: freshnessEligible,
        policy,
        freshness: { eligible: freshnessEligible, reason: freshnessReason, latestManagedAt: latestManaged?.createdAt ?? null, age },
        snapshots: {
          total: repositorySnapshots.length,
          keepCount: keep.length,
          removeCount: remove.length,
          remove: remove.map((snapshot) => ({ id: snapshot.id, time: snapshot.time, tags: snapshot.tags ?? [] })),
        },
        failedCheckpoints: {
          total: checkpoints.length,
          removeCount: checkpoints.filter((checkpoint) => checkpoint.eligible).length,
          removeBytes: checkpoints.filter((checkpoint) => checkpoint.eligible).reduce((sum, checkpoint) => sum + checkpoint.bytes, 0),
          entries: checkpoints,
        },
      };
    } finally {
      if (!allowActive) this.previewing = false;
    }
  }

  async cleanup(job) {
    this.update(job, { stage: 'retention-preview' });
    const preview = await this.retentionPreview({}, true);
    const result = {
      skipped: !preview.eligible,
      reason: preview.freshness.reason,
      policy: preview.policy,
      snapshotCandidates: preview.snapshots.removeCount,
      snapshotCandidateIds: preview.snapshots.remove.map((snapshot) => snapshot.id),
      snapshotsRemoved: 0,
      checkpointCandidates: preview.failedCheckpoints.removeCount,
      checkpointCandidateIds: preview.failedCheckpoints.entries.filter((entry) => entry.eligible).map((entry) => entry.id),
      checkpointsRemoved: 0,
      checkpointBytesRemoved: 0,
    };
    if (!preview.eligible) {
      this.update(job, { cleanup: result });
      return 'succeeded';
    }
    if (preview.policy.localRetention === 'tiered' && preview.snapshots.removeCount > 0) {
      this.update(job, { stage: 'snapshot-prune', cleanup: result });
      const env = await this.environment('local');
      try {
        await this.runCommand('restic', this.retentionArgs(preview.policy, false), { env, capture: false, timeout: 2 * 60 * 60 * 1000 });
        result.snapshotsRemoved = preview.snapshots.removeCount;
      } finally {
        await this.reconcileLocalSnapshots(env);
      }
    }
    this.update(job, { stage: 'failed-checkpoint-cleanup', cleanup: result });
    const root = join(this.config.legacyDir, 'v2', 'failed-checkpoints');
    const failures = [];
    for (const checkpoint of preview.failedCheckpoints.entries.filter((entry) => entry.eligible)) {
      try {
        await rm(inside(root, checkpoint.id), { recursive: true, force: true });
        result.checkpointsRemoved += 1;
        result.checkpointBytesRemoved += checkpoint.bytes;
      } catch {
        failures.push(checkpoint.id);
      }
    }
    this.update(job, { cleanup: { ...result, checkpointFailures: failures } });
    return failures.length ? 'partial' : 'succeeded';
  }

  async restoreSnapshot(job) {
    const snapshot = this.store.snapshot(job.snapshotId);
    if (!snapshot) throw new OperationError('UNKNOWN_SNAPSHOT', 'Snapshot is not managed by this service.');
    const root = join(this.config.stateDir, 'jobs', job.id, 'restored');
    await mkdir(root, { recursive: true });
    const target = job.repository ?? 'local';
    if (target === 'local' && snapshot.localMissingAt) throw new OperationError('LOCAL_SNAPSHOT_MISSING', 'The selected local snapshot has expired.');
    const id = target === 'remote' ? snapshot.remoteId : snapshot.id;
    if (!validSnapshotId(id)) throw new OperationError('UNKNOWN_SNAPSHOT', 'The selected repository has no matching snapshot.');
    if (target === 'remote') await this.ensureRepository('remote');
    await command('restic', ['restore', id, '--target', root, '--verify'], { env: await this.environment(target), capture: false });
    const bundle = inside(root, snapshot.bundlePath.replace(/^\/+/, ''));
    const manifest = JSON.parse(await readFile(join(bundle, 'manifest.json'), 'utf8'));
    if (manifest.schema !== 1 || manifest.environment !== this.config.environment || manifest.batchId !== snapshot.jobId) throw new OperationError('INVALID_MANIFEST', 'The snapshot manifest does not match this environment.');
    await verifyInventory(bundle, manifest.files);
    const media = snapshot.mediaPath ? inside(root, snapshot.mediaPath.replace(/^\/+/, '')) : null;
    if (media) await verifyInventory(media, manifest.media.inventory);
    return { root, bundle, manifest, media, snapshot };
  }

  async check(job) {
    this.update(job, { stage: 'repository-check' });
    const target = job.repository ?? 'local';
    if (target === 'remote') await this.ensureRepository('remote');
    await this.profile(job, target, 'check');
    if (job.snapshotId) {
      this.update(job, { stage: 'restore-check' });
      const restored = await this.restoreSnapshot(job);
      await command('pg_restore', ['--list', join(restored.bundle, 'postgres.dump')], { capture: false });
      await command('redis-check-rdb', [join(restored.bundle, 'redis.rdb')], { capture: false });
      this.store.saveSnapshot({ ...restored.snapshot, [target === 'remote' ? 'remoteCheckedAt' : 'checkedAt']: Date.now() });
    }
    return 'succeeded';
  }

  async export(job, passwordFile) {
    this.update(job, { stage: 'encrypted-export' });
    const source = this.store.snapshot(job.snapshotId);
    const target = job.repository ?? 'local';
    const sourceId = target === 'remote' ? source.remoteId : source.id;
    if (target === 'remote') await this.ensureRepository('remote');
    const repository = join(this.config.stateDir, 'jobs', job.id, 'export-repository');
    const destinationEnvironment = { ...await this.environment(target), RESTIC_REPOSITORY: repository, RESTIC_PASSWORD_FILE: passwordFile };
    await command('restic', ['init', '--repository-version', '2'], { env: destinationEnvironment });
    await command('restic', ['copy', '--from-repo', this.config[target].repository, '--from-password-file', this.config[target].passwordFile, sourceId], { env: destinationEnvironment, capture: false });
    await command('restic', ['check'], { env: destinationEnvironment, capture: false });
    const destination = join(this.config.stateDir, 'exports', job.id + '.tar');
    await command('tar', ['--create', '--file', destination, '--directory', repository, '.'], { capture: false });
    this.update(job, { exportPath: destination, exportEncrypted: true, exportFormat: 'restic-repository-tar', exportExpiresAt: Date.now() + 60 * 60 * 1000, exportBytes: (await stat(destination)).size, exportSha256: await fileHash(destination) });
    return 'succeeded';
  }

  async rehearsal(job) {
    if (!this.config.runner) throw new OperationError('RUNNER_NOT_CONFIGURED', 'The isolated rehearsal runner is not configured.', 503);
    this.update(job, { stage: 'rehearsal-prepare' });
    const restored = await this.restoreSnapshot(job);
    const prepared = inside(this.config.jobsDir, job.id);
    await mkdir(prepared, { recursive: true });
    await copyTree(join(restored.bundle, 'postgres.dump'), join(prepared, 'postgres.dump'));
    await copyTree(join(restored.bundle, 'redis.rdb'), join(prepared, 'redis.rdb'));
    await copyTree(join(restored.bundle, 'files'), join(prepared, 'files'));
    if (restored.media) await copyTree(restored.media, join(prepared, 'media'));
    await atomicJson(join(prepared, 'manifest.json'), restored.manifest);
    const endpoint = new URL('/v1/restore', this.config.runner.url);
    const token = await readSecret(this.config.runner.tokenFile);
    let response = await fetch(endpoint, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify({ jobId: job.id }), signal: AbortSignal.timeout(10000) });
    if (!response.ok) {
      await rm(prepared, { recursive: true, force: true });
      throw new OperationError('RUNNER_UNAVAILABLE', 'The rehearsal runner rejected the restore.', 503);
    }
    this.update(job, { stage: 'rehearsal-running' });
    const deadline = Date.now() + 45 * 60 * 1000;
    while (Date.now() < deadline) {
      await new Promise((done) => setTimeout(done, 2000));
      response = await fetch(new URL('/v1/jobs/' + job.id, this.config.runner.url), { headers: { authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new OperationError('RUNNER_UNAVAILABLE', 'The rehearsal runner stopped responding.', 503);
      const result = await response.json();
      this.update(job, { stage: result.stage ?? 'rehearsal-running', progress: result.progress ?? null });
      if (result.state === 'failed') throw new OperationError('REHEARSAL_FAILED', 'Isolated restore verification failed.', 503);
      if (result.state === 'succeeded') {
        this.store.saveSnapshot({ ...restored.snapshot, [job.repository === 'remote' ? 'remoteRehearsedAt' : 'rehearsedAt']: Date.now() });
        this.update(job, { rehearsal: { counts: result.counts, oidcKeyPreserved: result.oidcKeyPreserved, mediaVerified: result.mediaVerified, appHealthy: result.appHealthy, redisRestoredKeys: result.redisRestoredKeys, redisSanitized: result.redisSanitized, expiresAt: result.expiresAt, publicUrl: this.config.runner.publicUrl ?? null } });
        return result.mediaVerified ? 'succeeded' : 'partial';
      }
    }
    throw new OperationError('REHEARSAL_TIMEOUT', 'The isolated restore exceeded its time limit.', 503);
  }

  async execute(job, exportPassword = null) {
    this.update(job, { state: 'running', startedAt: Date.now() });
    try {
      let exportPasswordFile = null;
      if (exportPassword) {
        exportPasswordFile = join(this.config.stateDir, 'jobs', job.id, 'export-password');
        await mkdir(join(this.config.stateDir, 'jobs', job.id), { recursive: true });
        await import('node:fs/promises').then(({ writeFile }) => writeFile(exportPasswordFile, exportPassword, { mode: 0o600 }));
      }
      const state = await ({ backup: () => this.backup(job), check: () => this.check(job), export: () => this.export(job, exportPasswordFile), 'restore-rehearsal': () => this.rehearsal(job), cleanup: () => this.cleanup(job) })[job.kind]();
      this.update(job, { state, stage: 'complete', finishedAt: Date.now(), progress: null });
    } catch (error) {
      this.update(job, { state: 'failed', stage: job.stage, finishedAt: Date.now(), error: error.code ?? 'OPERATION_FAILED', progress: null });
    } finally {
      const work = inside(join(this.config.stateDir, 'jobs'), job.id);
      if (job.kind !== 'backup' || job.snapshotId) await rm(work, { recursive: true, force: true }).catch(() => {});
      else await this.quarantineWork(job.id).catch(() => { this.update(job, { cleanupError: 'CHECKPOINT_RELOCATION_FAILED' }); });
      this.active = null;
      if (job.kind === 'cleanup') {
        const retry = job.state !== 'succeeded' || job.cleanup?.skipped;
        const nextCleanupAt = Date.now() + (retry ? 60 * 60 * 1000 : 24 * 60 * 60 * 1000);
        this.nextCleanupAt = this.store.settings().cleanupEnabled ? nextCleanupAt : null;
        this.store.setMaintenance({ lastCleanupAt: job.finishedAt ?? Date.now(), lastResult: job.cleanup ?? { error: job.error ?? 'OPERATION_FAILED' }, nextCleanupAt: this.nextCleanupAt });
      }
      await this.cleanupExports();
    }
  }

  async cleanupExports() {
    for (const prior of this.store.jobs()) if (prior.exportPath && prior.exportExpiresAt < Date.now()) await unlink(prior.exportPath).catch(() => {});
    for (const name of await readdir(join(this.config.stateDir, 'exports')).catch(() => [])) {
      if (!name.endsWith('.tar') || !validJobId(name.slice(0, -4))) continue;
      const path = inside(join(this.config.stateDir, 'exports'), name);
      const metadata = await lstat(path);
      if (metadata.isFile() && metadata.mtimeMs < Date.now() - 60 * 60 * 1000 && this.active?.id !== name.slice(0, -4)) await unlink(path).catch(() => {});
    }
  }

  exportStream(id) {
    if (!validJobId(id)) throw new OperationError('INVALID_JOB', 'Invalid export job.');
    const job = this.store.job(id);
    if (!job?.exportPath || job.state !== 'succeeded' || job.exportExpiresAt < Date.now()) throw new OperationError('EXPORT_EXPIRED', 'The prepared export is missing or expired.', 404);
    return { stream: createReadStream(job.exportPath), bytes: job.exportBytes, filename: 'captraw-' + this.config.environment + '-' + id + '.tar' };
  }

  close() { clearInterval(this.timer); this.store?.close(); }
}
