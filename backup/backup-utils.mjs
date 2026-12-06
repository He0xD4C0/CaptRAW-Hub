/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

// Backup comparison helpers (no side effects).
//
// pg_dump emits two per-session random token lines - a "restrict <token>" near
// the top and an "unrestrict <token>" at the very end. They differ on every run
// even when the database content is unchanged, so content comparisons strip them
// before hashing/equality checks. This module backs both the automatic dedup in
// backup-db.mjs and the manual --compare subcommand.

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';

const NL = String.fromCharCode(10);
const BS = 92; // 0x5c backslash

function isTokenLine(line) {
	if (line.charCodeAt(0) !== BS) return false;
	const rest = line.slice(1);
	return rest.indexOf('restrict ') === 0 || rest.indexOf('unrestrict ') === 0;
}

export function normalizeDump(plainBuffer) {
	const lines = plainBuffer.toString('utf8').split(NL);
	const kept = [];
	for (const line of lines) {
		if (!isTokenLine(line)) kept.push(line);
	}
	return Buffer.from(kept.join(NL), 'utf8');
}

function sha256Hex(buf) {
	return createHash('sha256').update(buf).digest('hex');
}

export function dumpHash(plainBuffer) {
	return sha256Hex(normalizeDump(plainBuffer));
}

export function compareDumps(fileA, fileB) {
	const result = { identical: false, hashA: '', hashB: '', error: null };
	try {
		const a = normalizeDump(gunzipSync(readFileSync(fileA)));
		const b = normalizeDump(gunzipSync(readFileSync(fileB)));
		result.hashA = sha256Hex(a);
		result.hashB = sha256Hex(b);
		result.identical = result.hashA === result.hashB;
	} catch (err) {
		result.error = err && err.message ? err.message : String(err);
	}
	return result;
}

export function findPreviousDump(dir, newName, suffix = null) {
	const files = readdirSync(dir).filter((f) => f.endsWith(suffix ?? '.sql.gz')).sort();
	const idx = files.indexOf(newName);
	if (idx > 0) return join(dir, files[idx - 1]);
	if (idx === -1 && files.length > 0) return join(dir, files[files.length - 1]);
	return null;
}
