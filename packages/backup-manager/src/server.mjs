/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { Manager } from './manager.mjs';
import { OperationError, authenticate, jsonBody, jsonResponse, readSecret } from './util.mjs';

const config = JSON.parse(await readFile(process.env.BACKUP_MANAGER_CONFIG ?? '/secrets/manager.json', 'utf8'));
const token = await readSecret(config.tokenFile);
if (token.length < 32) throw new Error('Backup API token must contain at least 32 characters.');
const manager = new Manager(config);
await manager.initialize();
const server = createServer(async (request, response) => {
  try {
    if (request.url === '/healthz' && request.method === 'GET') { jsonResponse(response, manager.ready ? 200 : 503, { ready: manager.ready }); return; }
    if (!authenticate(request.headers.authorization, token)) throw new OperationError('UNAUTHORIZED', 'Authentication is required.', 401);
    if (request.url === '/v1/status' && request.method === 'GET') jsonResponse(response, 200, await manager.status());
    else if (request.url === '/v1/history' && request.method === 'GET') jsonResponse(response, 200, manager.history());
    else if (request.url === '/v1/settings' && request.method === 'PUT') {
      jsonResponse(response, 200, manager.setSettings(await jsonBody(request)));
    } else if (request.url === '/v1/retention-preview' && request.method === 'POST') {
      jsonResponse(response, 200, await manager.retentionPreview(await jsonBody(request)));
    } else if (request.url === '/v1/remote-settings' && request.method === 'PUT') jsonResponse(response, 200, await manager.configureRemote(await jsonBody(request)));
    else if (request.url === '/v1/media-settings' && request.method === 'PUT') jsonResponse(response, 200, await manager.configureMedia(await jsonBody(request)));
    else if (request.url === '/v1/jobs' && request.method === 'POST') jsonResponse(response, 202, manager.enqueue(await jsonBody(request), request.headers['x-captraw-actor']));
    else if (request.url?.startsWith('/v1/exports/') && request.method === 'GET') {
      const result = manager.exportStream(request.url.slice('/v1/exports/'.length));
      response.writeHead(200, { 'content-type': 'application/x-tar', 'content-length': result.bytes, 'content-disposition': 'attachment; filename="' + result.filename + '"', 'cache-control': 'no-store' });
      result.stream.on('error', () => response.destroy());
      result.stream.pipe(response);
    } else throw new OperationError('NOT_FOUND', 'Endpoint not found.', 404);
  } catch (error) {
    if (!response.headersSent) jsonResponse(response, error.status ?? 500, { error: { code: error.code ?? 'INTERNAL_ERROR', message: error instanceof OperationError ? error.message : 'Backup operation failed.' } });
    else response.destroy();
  }
});
server.requestTimeout = 120000;
server.headersTimeout = 15000;
server.listen(4310, '0.0.0.0');
const shutdown = () => { if (manager.active) process.exit(1); server.close(() => { manager.close(); process.exit(0); }); };
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
