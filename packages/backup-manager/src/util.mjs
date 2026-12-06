/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { cp, lstat, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { spawn } from 'node:child_process';

export class OperationError extends Error {
  constructor(code, message, status = 400) { super(message); this.code = code; this.status = status; }
}

export const validJobId = (value) => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
export const validSnapshotId = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

export function authenticate(header, expected) {
  if (typeof header !== 'string' || !expected || expected.length < 32) return false;
  const actual = Buffer.from(header);
  const target = Buffer.from('Bearer ' + expected);
  return actual.length === target.length && timingSafeEqual(actual, target);
}

export function inside(root, path) {
  const base = resolve(root);
  const result = resolve(base, path);
  const rel = relative(base, result);
  if (rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))) return result;
  throw new OperationError('INVALID_PATH', 'Path escapes its fixed root.');
}

export async function readSecret(file) {
  const value = (await readFile(file, 'utf8')).trim();
  if (!value) throw new OperationError('MISSING_SECRET', 'A required secret file is empty.', 503);
  return value;
}

export async function atomicJson(path, value) {
  await mkdir(dirname(path), { recursive: true });
  const temporary = path + '.part';
  await writeFile(temporary, JSON.stringify(value, null, 2), { mode: 0o600 });
  await rename(temporary, path);
}

export async function fileHash(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export async function copyTree(source, destination) {
  const stat = await lstat(source);
  if (stat.isSymbolicLink()) throw new OperationError('UNSAFE_FILE', 'Backup inputs must not contain symbolic links.');
  if (stat.isDirectory()) {
    await mkdir(destination, { recursive: true });
    for (const item of await readdir(source)) await copyTree(join(source, item), join(destination, item));
  } else if (stat.isFile()) {
    await mkdir(dirname(destination), { recursive: true });
    await cp(source, destination, { force: false, errorOnExist: true });
  } else {
    throw new OperationError('UNSAFE_FILE', 'Backup input is not a regular file.');
  }
}

export async function inventory(root, prefix = '') {
  const result = [];
  for (const item of (await readdir(join(root, prefix))).sort()) {
    const name = prefix ? prefix + '/' + item : item;
    const path = inside(root, name);
    const stat = await lstat(path);
    if (stat.isDirectory()) result.push(...await inventory(root, name));
    else if (stat.isFile()) result.push({ path: name, size: stat.size, sha256: await fileHash(path) });
    else throw new OperationError('UNSAFE_FILE', 'Backup inputs must contain only regular files and directories.');
  }
  return result;
}

export async function verifyInventory(root, entries) {
  if (!Array.isArray(entries)) throw new OperationError('INVALID_MANIFEST', 'The backup manifest has no file inventory.');
  for (const entry of entries) {
    if (!entry || typeof entry.path !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256)) throw new OperationError('INVALID_MANIFEST', 'The file inventory is invalid.');
    const path = inside(root, entry.path);
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size !== entry.size || await fileHash(path) !== entry.sha256) throw new OperationError('CHECKSUM_FAILED', 'Backup file checksum verification failed.');
  }
}

export async function stopProcessGroup(child, graceMilliseconds = 10000) {
  if (!child?.pid) return;
  const grouped = process.platform === 'linux';
  const kill = (signal) => {
    try { if (grouped) process.kill(-child.pid, signal); else child.kill(signal); }
    catch (error) { if (error.code !== 'ESRCH') throw error; }
  };
  const alive = () => {
    if (!grouped) return child.exitCode === null && child.signalCode === null;
    try { process.kill(-child.pid, 0); return true; }
    catch (error) { if (error.code === 'ESRCH') return false; throw error; }
  };
  if (!alive()) return;
  kill('SIGTERM');
  const deadline = Date.now() + graceMilliseconds;
  while (alive() && Date.now() < deadline) await new Promise((done) => setTimeout(done, 50));
  if (alive()) kill('SIGKILL');
}

export function command(executable, args, options = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(executable, args, {
      env: { ...process.env, ...options.env },
      cwd: options.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
      detached: process.platform !== 'win32',
    });
    let output = '';
    let remainder = '';
    const limit = options.maxOutput ?? 16 * 1024 * 1024;
    let completed = false;
    let hardTimeout;
    const terminate = (signal) => {
      try { if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, signal); else child.kill(signal); } catch {}
    };
    const timeout = setTimeout(() => {
      terminate('SIGTERM');
      hardTimeout = setTimeout(() => terminate('SIGKILL'), 5000);
      hardTimeout.unref();
    }, options.timeout ?? 60 * 60 * 1000);
    const fail = (error) => { if (!completed) { completed = true; clearTimeout(timeout); reject(error); } };
    child.on('error', () => fail(new OperationError('TOOL_UNAVAILABLE', executable + ' could not start.', 503)));
    const lines = (chunk) => {
      remainder += chunk.toString('utf8');
      const parts = remainder.split('\n');
      remainder = parts.pop();
      for (const line of parts) options.onLine?.(line);
      if (remainder.length > 1024 * 1024) remainder = remainder.slice(-1024 * 1024);
    };
    child.stdout.on('data', (chunk) => {
      if (options.capture !== false && output.length + chunk.length > limit) {
        terminate('SIGTERM');
        fail(new OperationError('OUTPUT_TOO_LARGE', executable + ' output exceeded its limit.'));
        return;
      }
      if (options.capture !== false) output += chunk.toString('utf8');
      lines(chunk);
    });
    child.stderr.on('data', lines);
    child.on('close', (code, signal) => {
      clearTimeout(timeout);
      clearTimeout(hardTimeout);
      if (remainder) options.onLine?.(remainder);
      if (completed) return;
      completed = true;
      if (code === 0) resolvePromise(output);
      else reject(new OperationError('TOOL_FAILED', executable + ' failed (' + (signal ?? code) + ').', 503));
    });
  });
}

export async function streamFile(source, destination) {
  await mkdir(dirname(destination), { recursive: true });
  await pipeline(createReadStream(source), createWriteStream(destination, { flags: 'wx', mode: 0o600 }));
}

export async function jsonBody(request, limit = 16384) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new OperationError('BODY_TOO_LARGE', 'Request body is too large.', 413);
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new OperationError('INVALID_JSON', 'A JSON request body is required.'); }
}

export function jsonResponse(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify(body));
}
