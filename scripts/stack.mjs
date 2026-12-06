/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { existsSync, mkdirSync, readFileSync, writeFileSync, createReadStream, unlinkSync } from 'node:fs';
const [environment, action] = process.argv.slice(2);
if (!['production', 'development', 'rehearsal'].includes(environment)) throw new Error('Choose production, development or rehearsal');
const root = fileURLToPath(new URL('../../', import.meta.url));
const folder = resolve(root, environment);
if (!existsSync(resolve(folder, 'compose.yml'))) throw new Error('Stack is not configured: ' + folder);
const composeArgs = ['compose', '--project-name', 'captraw-' + environment, '--env-file', resolve(folder, '.env'), '--file', resolve(folder, 'compose.yml')];
const hasManagedBackup = existsSync(resolve(folder, 'backup.compose.yml'));
if (hasManagedBackup) composeArgs.push('--file', resolve(folder, 'backup.compose.yml'));
if (action === 'archive-release') {
  // Resolve the pinned app image without printing interpolated production secrets.
  const config = spawnSync('docker', [...composeArgs, 'config', '--format', 'json'], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  if (config.status !== 0) throw new Error('Unable to resolve stack image');
  const services = JSON.parse(config.stdout).services;
  const imageReferences = Object.fromEntries(Object.entries(services).filter(([, service]) => service.image).map(([name, service]) => [name, service.image]));
  const references = [...new Set(Object.values(imageReferences))];
  const inspect = spawnSync('docker', ['image', 'inspect', '--format', '{{.Id}}', ...references], { encoding: 'utf8' });
  const ids = inspect.stdout?.trim().split(/\r?\n/) ?? [];
  if (inspect.status !== 0 || ids.length !== references.length || ids.some(id => !/^sha256:[a-f0-9]{64}$/.test(id))) throw new Error('A pinned stack image is not available');
  const resolvedImages = new Map(references.map((reference, index) => [reference, ids[index]]));
  const images = Object.fromEntries(Object.entries(imageReferences).map(([name, reference]) => [name, resolvedImages.get(reference)]));
  const source = fileURLToPath(new URL('../', import.meta.url));
  const listing = spawnSync('git', ['ls-files', '-c', '-o', '--exclude-standard', '-z'], { cwd: source, maxBuffer: 16 * 1024 * 1024 });
  if (listing.status !== 0) throw new Error('Unable to enumerate source');
  const files = [...new Set(listing.stdout.toString('utf8').split('\0').filter(Boolean))].filter(name =>
    !/^(?:\.git|\.config|files|logs|temp|built[^/]*)(?:\/|$)/.test(name)
    && !/(^|\/)(?:node_modules|built[^/]*)(?:\/|$)/.test(name)
    && !/(^|\/)(?:\.env(?:\..*)?|database\.env)$|\.(?:pem|key|sql(?:\.gz)?)$/i.test(name)
    && existsSync(resolve(source, name)));
  const destination = environment === 'production'
    ? resolve(root, 'backup', 'data', 'releases', environment, randomUUID())
    : resolve(root, 'backup', 'data', environment, 'releases', randomUUID());
  mkdirSync(destination, { recursive: true });
  const listFile = resolve(destination, 'source-files.nul');
  writeFileSync(listFile, files.join('\0') + '\0', { flag: 'wx' });
  const sourceFile = resolve(destination, 'source.tar.gz');
  const archived = spawnSync('tar', ['-czf', sourceFile, '--null', '-T', listFile], { cwd: source, stdio: 'inherit' });
  if (archived.status !== 0) throw new Error('Source archive failed');
  unlinkSync(listFile);
  const imageFile = resolve(destination, 'image.tar');
  // Stable archive tags survive an offline load even when a daemon rewrites an image index.
  const recoveryImages = Object.fromEntries(Object.entries(images).map(([name, id]) => [name, 'captraw-recovery:' + id.slice(7)]));
  for (const [id, tag] of new Map(Object.entries(images).map(([name, id]) => [id, recoveryImages[name]]))) {
    const tagged = spawnSync('docker', ['image', 'tag', id, tag], { stdio: 'inherit' });
    if (tagged.status !== 0) throw new Error('Unable to name recovery image');
  }
  const saved = spawnSync('docker', ['image', 'save', '--output', imageFile, ...new Set(Object.values(recoveryImages))], { stdio: 'inherit' });
  if (saved.status !== 0) throw new Error('Image archive failed');
  const sha = async path => {
    const hash = createHash('sha256');
    await pipeline(createReadStream(path), hash);
    return hash.digest('hex');
  };
  const manifest = {
    schema: 1, environment, createdAt: new Date().toISOString(), imageId: images.app, images, imageReferences, recoveryImages,
    version: JSON.parse(readFileSync(resolve(source, 'package.json'), 'utf8')).version,
    imageFile: 'image.tar', sourceFile: 'source.tar.gz', imageSha256: await sha(imageFile), sourceSha256: await sha(sourceFile),
  };
  writeFileSync(resolve(destination, 'release.json'), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
  console.log(destination);
  process.exit(0);
}
if (action === 'backup' && !hasManagedBackup) throw new Error('Configure backup.compose.yml before starting the backup manager.');
const commands = {
  start: ['up', '-d', 'gateway'],
  stop: ['stop', 'gateway', 'app'],
  status: ['ps', '-a'],
  logs: ['logs', '--tail', '80', 'app'],
  infrastructure: ['up', '-d', 'postgres', 'redis'],
  migrate: ['run', '--rm', 'app', 'pnpm', 'migrate'],
  backup: ['up', '-d', 'backup-manager', 'backup-runner', 'backup-rehearsal-gateway'],
};
if (!commands[action]) throw new Error('Choose start, stop, status, logs, infrastructure, migrate, backup or archive-release');
const result = spawnSync('docker', [...composeArgs, ...commands[action]], {stdio:'inherit'});
if (result.error) throw result.error;
process.exit(result.status ?? 1);
