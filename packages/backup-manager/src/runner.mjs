/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createServer } from 'node:http';
import { createWriteStream } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, rm, symlink, lstat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { OperationError, atomicJson, authenticate, command, fileHash, inside, jsonBody, jsonResponse, readSecret, stopProcessGroup, validJobId, verifyInventory } from './util.mjs';

const config = JSON.parse(await readFile(process.env.BACKUP_RUNNER_CONFIG ?? '/secrets/runner.json', 'utf8'));
const token = await readSecret(config.tokenFile);
if (token.length < 32 || !config.jobsDir || !config.appRoot) throw new Error('Invalid isolated runner configuration.');
const publicUrl = new URL(config.publicUrl ?? 'http://localhost:3001');
if (!['localhost', '127.0.0.1'].includes(publicUrl.hostname) || publicUrl.protocol !== 'http:' || publicUrl.username || publicUrl.password || publicUrl.pathname !== '/' || publicUrl.search || publicUrl.hash) throw new Error('Rehearsal browser access must remain on loopback HTTP.');
const publicOrigin = publicUrl.origin;
await mkdir(config.jobsDir, { recursive: true });
let active = null;
let app = null;
let redis = null;
let postgresDirectory = null;
let shutdownPromise = null;

const pgEnv = { PGHOST: '127.0.0.1', PGPORT: '55432', PGUSER: 'rehearsal', PGDATABASE: 'captraw_rehearsal', PGCONNECT_TIMEOUT: '5' };
const pgArgs = ['-h', '127.0.0.1', '-p', '55432', '-U', 'rehearsal'];
const resultPath = (id) => inside(config.jobsDir, id + '/result.json');
async function save(values) { Object.assign(active, values); await atomicJson(resultPath(active.id), active); }

async function archiveResult(job) {
  if (!job || !validJobId(job.id)) return;
  const root = inside(config.jobsDir, job.id);
  await atomicJson(join(config.jobsDir, 'results', job.id + '.json'), job);
  await rm(root, { recursive: true, force: true });
}

for (const name of await readdir(config.jobsDir)) {
  if (!validJobId(name)) continue;
  const root = inside(config.jobsDir, name);
  const metadata = await lstat(root);
  if (!metadata.isDirectory()) throw new OperationError('UNSAFE_RUNNER_LAYOUT', 'Rehearsal jobs must be regular directories.');
  const result = await readFile(resultPath(name), 'utf8').catch(() => readFile(join(config.jobsDir, 'results', name + '.json'), 'utf8')).then(JSON.parse).catch(() => null);
  if (result || metadata.mtimeMs < Date.now() - 60 * 60 * 1000) await archiveResult({ ...(result ?? {}), id: name, state: 'interrupted', error: 'RUNNER_RESTARTED', appHealthy: false, finishedAt: Date.now() });
}

async function assertIsolated() {
  if (config.networkRestricted !== true) throw new OperationError('NETWORK_NOT_ISOLATED', 'The runner must be explicitly configured as isolated.');
  const routes = await readFile('/proc/net/route', 'utf8');
  if (routes.trim().split('\n').slice(1).some((line) => line.trim().split(/\s+/)[1] === '00000000')) throw new OperationError('NETWORK_NOT_ISOLATED', 'Refusing to restore production data on a network with an IPv4 default route.');
  const routes6 = await readFile('/proc/net/ipv6_route', 'utf8').catch(() => '');
  if (routes6.split('\n').some((line) => { const fields = line.trim().split(/\s+/); return fields.length > 8 && fields[0] === '0'.repeat(32) && fields[1] === '00' && fields.at(-1) !== 'lo'; })) throw new OperationError('NETWORK_NOT_ISOLATED', 'Refusing to restore production data on a network with an IPv6 default route.');
}

async function stopRuntime() {
  if (shutdownPromise) return shutdownPromise;
  const oldApp = app; app = null;
  const oldRedis = redis; redis = null;
  const oldPostgres = postgresDirectory; postgresDirectory = null;
  shutdownPromise = (async () => {
    await stopProcessGroup(oldApp);
    await stopProcessGroup(oldRedis);
    if (oldPostgres) await command('pg_ctl', ['-D', oldPostgres, '-m', 'fast', '-w', 'stop'], { timeout: 15000, capture: false }).catch(() => {});
  })();
  try { await shutdownPromise; } finally { shutdownPromise = null; }
}

async function psql(sql) {
  return command('psql', [...pgArgs, '-d', 'captraw_rehearsal', '-X', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-c', sql], { env: pgEnv });
}

function runtimeProcess(executable, args, path, env) {
  const log = createWriteStream(path, { flags: 'a', mode: 0o600 });
  const child = spawn(executable, args, { cwd: config.appRoot, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'], shell: false, detached: process.platform === 'linux' });
  child.stdout.pipe(log, { end: false }); child.stderr.pipe(log, { end: false });
  child.on('error', () => log.end());
  child.on('close', () => log.end());
  return child;
}

async function sanitize(root) {
  const columns = JSON.parse(await psql('SELECT coalesce(json_agg(column_name),\'[]\'::json) FROM information_schema.columns WHERE table_schema=\'public\' AND table_name=\'meta\''));
  const values = {
    enableEmail: 'false', enableSms: 'false', enableQqLogin: 'false', enableQqSso: 'false', enableOidc: 'false', useObjectStorage: 'false', disableRegistration: 'true', federation: "'none'",
    enableServiceWorker: 'false', enableHcaptcha: 'false', enableMcaptcha: 'false', enableRecaptcha: 'false', enableTurnstile: 'false', enableTestcaptcha: 'false', sensitiveMediaDetection: "'none'", enableSensitiveMediaDetectionForVideos: 'false', urlPreviewEnabled: 'false', proxyRemoteFiles: 'false', cacheRemoteFiles: 'false', cacheRemoteSensitiveFiles: 'false', allowExternalApRedirect: 'false', enablePhoneBinding: 'false', phoneRequiredForSignup: 'false', qqAllowSignup: 'false', qqAllowBind: 'false',
    ...Object.fromEntries(['smtpHost', 'smtpPort', 'smtpUser', 'smtpPass', 'qqClientId', 'qqClientSecret', 'qqSsoAppId', 'qqSsoAppKey', 'smsAliAccessKeyId', 'smsAliAccessKeySecret', 'smsAliSignName', 'smsAliTemplateCode', 'objectStorageAccessKey', 'objectStorageSecretKey', 'objectStorageBucket', 'objectStoragePrefix', 'objectStorageBaseUrl', 'objectStorageEndpoint', 'objectStorageRegion', 'objectStoragePort', 'hcaptchaSiteKey', 'hcaptchaSecretKey', 'mcaptchaSitekey', 'mcaptchaSecretKey', 'mcaptchaInstanceUrl', 'recaptchaSiteKey', 'recaptchaSecretKey', 'turnstileSiteKey', 'turnstileSecretKey', 'sensitiveMediaDetectionApiUrl', 'sensitiveMediaDetectionApiKey', 'deeplAuthKey', 'swPublicKey', 'swPrivateKey', 'urlPreviewSummaryProxyUrl', 'googleAnalyticsMeasurementId', 'iconUrl', 'bannerUrl', 'backgroundImageUrl', 'mascotImageUrl', 'logoImageUrl', 'app192IconUrl', 'app512IconUrl'].map((column) => [column, 'NULL'])),
  };
  const assignments = Object.entries(values).filter(([column]) => columns.includes(column)).map(([column, value]) => '"' + column + '"=' + value);
  if (assignments.length) await psql('UPDATE meta SET ' + assignments.join(','));
  const mediaRoot = join(root, 'media');
  const hasMedia = await lstat(mediaRoot).then((value) => value.isDirectory()).catch(() => false);
  const rows = JSON.parse(await psql('SELECT coalesce(json_agg(x),\'[]\'::json) FROM (SELECT id,"accessKey","thumbnailAccessKey","webpublicAccessKey",url,"thumbnailUrl","webpublicUrl" FROM drive_file WHERE "userHost" IS NULL) x'));
  let restoredMedia = 0;
  let missingOwnMedia = 0;
  for (const row of rows) {
    if (!/^[a-zA-Z0-9_-]+$/.test(row.id)) throw new OperationError('INVALID_FILE_ID', 'An attachment has an invalid identifier.');
    const edits = [];
    for (const [key, column] of [['accessKey', 'url'], ['thumbnailAccessKey', 'thumbnailUrl'], ['webpublicAccessKey', 'webpublicUrl']]) {
      if (!row[column] && key !== 'accessKey') { edits.push('"' + key + '"=NULL,"' + column + '"=NULL'); continue; }
      const candidates = [row[key]];
      try { candidates.push(decodeURIComponent(new URL(row[column]).pathname).replace(/^\/+/, '')); } catch {}
      let input = null;
      for (const candidate of candidates.filter((item) => typeof item === 'string' && item.length)) {
        for (const directory of [join(root, 'files'), ...(hasMedia ? [mediaRoot] : [])]) {
          try { const possible = inside(directory, candidate); if ((await lstat(possible)).isFile()) { input = possible; break; } } catch {}
        }
        if (input) break;
      }
      if (input) {
        const name = 'restored-' + row.id + '-' + key;
        await copyFile(input, join(root, 'files', name));
        edits.push('"' + key + '"=\'' + name + '\',"' + column + '"=\'' + publicOrigin + '/files/' + name + '\'');
        restoredMedia++;
      } else {
        edits.push('"' + key + '"=NULL,"' + column + '"=' + (key === 'accessKey' ? "'" + publicOrigin + "/static-assets/dummy.png'" : 'NULL'));
        if (key === 'accessKey') missingOwnMedia++;
      }
    }
    await psql('UPDATE drive_file SET ' + edits.join(',') + ',"storedInternal"=true WHERE id=\'' + row.id + '\'');
  }
  // Prevent copied profiles from embedding production/cloud URLs in the test browser.
  await psql('UPDATE "user" SET "avatarUrl"=NULL,"bannerUrl"=NULL');
  return { restoredMedia, missingOwnMedia };
}

async function restore(id, previous) {
  await stopRuntime();
  if (previous?.id !== id) await archiveResult(previous);
  active = { id, state: 'running', stage: 'verifying', createdAt: Date.now() };
  await save({});
  const root = inside(config.jobsDir, id);
  try {
    await assertIsolated();
    const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
    if (manifest.schema !== 1 || !['production', 'development', 'rehearsal'].includes(manifest.environment)) throw new OperationError('INVALID_MANIFEST', 'Invalid restore manifest.');
    await verifyInventory(root, manifest.files.filter((entry) => ['postgres.dump', 'redis.rdb'].includes(entry.path) || entry.path.startsWith('files/')));
    if (!manifest.files.some((entry) => entry.path === 'postgres.dump') || !manifest.files.some((entry) => entry.path === 'redis.rdb')) throw new OperationError('INVALID_MANIFEST', 'Database restore inputs are missing.');
    if (manifest.media.configured) await verifyInventory(join(root, 'media'), manifest.media.inventory);
    await command('redis-check-rdb', [join(root, 'redis.rdb')], { capture: false });
    await save({ stage: 'postgres-restore' });
    postgresDirectory = join(root, 'postgres');
    await command('initdb', ['-D', postgresDirectory, '-U', 'rehearsal', '--auth=trust', '--encoding=UTF8', '--locale=C.UTF-8'], { capture: false });
    await command('pg_ctl', ['-D', postgresDirectory, '-l', join(root, 'postgres.log'), '-o', '-h 127.0.0.1 -p 55432 -k /tmp -c shared_buffers=32MB -c max_connections=20', '-w', 'start'], { timeout: 60000, capture: false });
    await command('createdb', [...pgArgs, 'captraw_rehearsal'], { env: pgEnv });
    await command('pg_restore', [...pgArgs, '-d', 'captraw_rehearsal', '--no-owner', '--no-privileges', '--exit-on-error', join(root, 'postgres.dump')], { env: pgEnv, capture: false });
    const counts = JSON.parse(await psql('SELECT json_build_object(\'users\',(SELECT count(*) FROM "user"),\'notes\',(SELECT count(*) FROM note),\'files\',(SELECT count(*) FROM drive_file),\'migrations\',(SELECT count(*) FROM migrations))'));
    await save({ stage: 'sanitizing', counts });
    const oidcPath = join(root, 'files', 'oidc', 'keys.json');
    const oidcEntry = manifest.files.find((entry) => entry.path === 'files/oidc/keys.json');
    const oidcKeyPreserved = oidcEntry ? await fileHash(oidcPath) === oidcEntry.sha256 : null;
    if (oidcKeyPreserved === false) throw new OperationError('OIDC_KEY_MISMATCH', 'The restored signing key does not match.');
    const { restoredMedia, missingOwnMedia } = await sanitize(root);
    const redisDirectory = join(root, 'redis');
    await mkdir(redisDirectory);
    await copyFile(join(root, 'redis.rdb'), join(redisDirectory, 'dump.rdb'));
    redis = runtimeProcess('redis-server', ['--bind', '127.0.0.1', '--port', '56379', '--protected-mode', 'yes', '--appendonly', 'no', '--save', '', '--dir', redisDirectory, '--dbfilename', 'dump.rdb'], join(root, 'redis.log'));
    for (let attempt = 0; ; attempt++) {
      try {
        const pong = await command('redis-cli', ['-e', '-h', '127.0.0.1', '-p', '56379', 'PING'], { timeout: 2000 });
        if (pong.trim() !== 'PONG') throw new OperationError('REDIS_NOT_READY', 'The restored Redis is still loading.');
        break;
      }
      catch (error) { if (attempt >= 20) throw error; await new Promise((done) => setTimeout(done, 500)); }
    }
    const keyspace = await command('redis-cli', ['-e', '-h', '127.0.0.1', '-p', '56379', 'INFO', 'keyspace']);
    const redisRestoredKeys = [...keyspace.matchAll(/db\d+:keys=(\d+)/g)].reduce((total, item) => total + Number(item[1]), 0);
    const flushed = await command('redis-cli', ['-e', '-h', '127.0.0.1', '-p', '56379', 'FLUSHALL', 'SYNC']);
    if (flushed.trim() !== 'OK') throw new OperationError('REDIS_SANITIZE_FAILED', 'Copied queues and sessions were not cleared.');
    const cleared = await command('redis-cli', ['-e', '-h', '127.0.0.1', '-p', '56379', 'INFO', 'keyspace']);
    if (/db\d+:keys=[1-9]/.test(cleared)) throw new OperationError('REDIS_SANITIZE_FAILED', 'Copied queues and sessions were not cleared.');
    const filesPath = join(config.appRoot, 'files');
    const existing = await lstat(filesPath).catch(() => null);
    if (existing && !existing.isSymbolicLink()) throw new OperationError('UNSAFE_RUNNER_LAYOUT', 'Runner files must be a per-job symbolic link.');
    if (existing) await rm(filesPath);
    await symlink(join(root, 'files'), filesPath, 'dir');
    const runtime = { url: publicOrigin, port: 3000, id: config.id ?? 'aid', clusterLimit: 1, db: { host: '127.0.0.1', port: 55432, db: 'captraw_rehearsal', user: 'rehearsal' }, redis: { host: '127.0.0.1', port: 56379 }, fulltextSearch: { provider: 'sqlLike' }, proxyRemoteFiles: false, proxyBypassHosts: [], allowedPrivateNetworks: [], skipSetup: true };
    await mkdir(join(config.appRoot, '.config'), { recursive: true });
    await writeFile(join(config.appRoot, '.config', 'rehearsal.json'), JSON.stringify(runtime));
    const appEnvironment = { NODE_ENV: 'development', MISSKEY_CONFIG_YML: 'rehearsal.json', MISSKEY_BUILD_DIR: 'built', PATH: process.env.PATH };
    await save({ stage: 'migrations' });
    await command('pnpm', ['migrate'], { env: appEnvironment, cwd: config.appRoot, capture: false });
    await command('pnpm', ['--filter', 'backend', 'check-migrations'], { env: appEnvironment, cwd: config.appRoot, capture: false });
    await save({ stage: 'app-start' });
    app = runtimeProcess('pnpm', ['start'], join(root, 'app.log'), appEnvironment);
    for (let attempt = 0; ; attempt++) {
      try {
        if (app.exitCode !== null) throw new OperationError('APP_START_FAILED', 'The restored application exited.');
        const health = await fetch('http://127.0.0.1:3000/healthz', { signal: AbortSignal.timeout(2000) });
        if (!health.ok) throw new Error('Not healthy');
        break;
      } catch (error) { if (attempt >= 90) throw error; await new Promise((done) => setTimeout(done, 1000)); }
    }
    await save({ state: 'succeeded', stage: 'complete', appHealthy: true, oidcKeyPreserved, mediaVerified: manifest.media.complete && missingOwnMedia === 0, restoredMedia, missingOwnMedia, redisRestoredKeys, redisSanitized: true, expiresAt: Date.now() + 60 * 60 * 1000, finishedAt: Date.now() });
  } catch (error) {
    await stopRuntime();
    await save({ state: 'failed', error: error.code ?? 'RESTORE_FAILED', finishedAt: Date.now() });
    await archiveResult(active);
  }
}

const server = createServer(async (request, response) => {
  try {
    if (request.url === '/healthz' && request.method === 'GET') { jsonResponse(response, 200, { ready: true }); return; }
    if (!authenticate(request.headers.authorization, token)) throw new OperationError('UNAUTHORIZED', 'Authentication is required.', 401);
    if (request.url === '/v1/restore' && request.method === 'POST') {
      if (active?.state === 'running') throw new OperationError('BUSY', 'A rehearsal restore is already running.', 409);
      const { jobId } = await jsonBody(request);
      if (!validJobId(jobId)) throw new OperationError('INVALID_JOB', 'Invalid restore job.');
      await lstat(join(inside(config.jobsDir, jobId), 'manifest.json'));
      const previous = active;
      active = { id: jobId, state: 'running', stage: 'queued' };
      jsonResponse(response, 202, active);
      void restore(jobId, previous).catch(async () => {
        if (active?.id === jobId) {
          active.state = 'failed'; active.error = 'RUNNER_FAILED';
          await atomicJson(resultPath(jobId), active).catch(() => {});
        }
      });
    } else if (request.url?.startsWith('/v1/jobs/') && request.method === 'GET') {
      const id = request.url.slice('/v1/jobs/'.length);
      if (!validJobId(id)) throw new OperationError('INVALID_JOB', 'Invalid restore job.');
      if (active?.id === id) { jsonResponse(response, 200, active); return; }
      const text = await readFile(resultPath(id), 'utf8').catch(() => readFile(join(config.jobsDir, 'results', id + '.json'), 'utf8')).catch(() => { throw new OperationError('NOT_FOUND', 'Restore job not found.', 404); });
      const result = JSON.parse(text);
      jsonResponse(response, 200, result);
    } else throw new OperationError('NOT_FOUND', 'Endpoint not found.', 404);
  } catch (error) { jsonResponse(response, error.status ?? 500, { error: { code: error.code ?? 'RUNNER_ERROR', message: error instanceof OperationError ? error.message : 'The rehearsal runner failed.' } }); }
});
server.listen(4311, '0.0.0.0');
setInterval(() => {
  if (active?.state === 'succeeded' && active.expiresAt < Date.now()) {
    const expired = active;
    active.state = 'expired';
    active.appHealthy = false;
    void stopRuntime().then(() => archiveResult(expired));
  }
}, 30000).unref();
process.on('SIGTERM', () => { void stopRuntime().finally(() => server.close()); });
process.on('SIGINT', () => { void stopRuntime().finally(() => server.close()); });
