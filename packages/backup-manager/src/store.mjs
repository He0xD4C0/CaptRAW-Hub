/*
 * SPDX-FileCopyrightText: syuilo and misskey-project
 * SPDX-License-Identifier: AGPL-3.0-only
 */

import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { OperationError, validSnapshotId } from './util.mjs';

export const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  intervalMinutes: 15,
  cleanupEnabled: true,
  localRetention: 'tiered',
  localFullDays: 7,
  localDailyDays: 30,
  localMonthlyMonths: 12,
  failedCheckpointDays: 14,
  remoteRetention: 'keep-all',
  remoteDays: 30,
});

export function normalizeSettings(value) {
  return { ...DEFAULT_SETTINGS, ...value };
}

export function validateSettings(value) {
  const normalized = normalizeSettings(value);
  if (typeof normalized.enabled !== 'boolean' || !Number.isInteger(normalized.intervalMinutes) || normalized.intervalMinutes < 15 || normalized.intervalMinutes > 1440) throw new OperationError('INVALID_SETTINGS', 'Backup interval must be between 15 and 1440 minutes.');
  if (typeof normalized.cleanupEnabled !== 'boolean') throw new OperationError('INVALID_SETTINGS', 'Cleanup enabled must be a boolean.');
  if (!['tiered', 'keep-all'].includes(normalized.localRetention)) throw new OperationError('INVALID_SETTINGS', 'Local retention must be tiered or keep-all.');
  if (!Number.isInteger(normalized.localFullDays) || normalized.localFullDays < 1 || normalized.localFullDays > 30) throw new OperationError('INVALID_SETTINGS', 'Recent full-retention days must be between 1 and 30.');
  if (!Number.isInteger(normalized.localDailyDays) || normalized.localDailyDays < 7 || normalized.localDailyDays > 3650 || normalized.localDailyDays < normalized.localFullDays) throw new OperationError('INVALID_SETTINGS', 'Daily retention must be between 7 and 3650 days and not shorter than recent full retention.');
  if (!Number.isInteger(normalized.localMonthlyMonths) || normalized.localMonthlyMonths < 1 || normalized.localMonthlyMonths > 120) throw new OperationError('INVALID_SETTINGS', 'Monthly retention must be between 1 and 120 months.');
  if (!Number.isInteger(normalized.failedCheckpointDays) || normalized.failedCheckpointDays < 1 || normalized.failedCheckpointDays > 365) throw new OperationError('INVALID_SETTINGS', 'Failed checkpoint retention must be between 1 and 365 days.');
  if (!['keep-all', 'days'].includes(normalized.remoteRetention) || !Number.isInteger(normalized.remoteDays) || normalized.remoteDays < 7 || normalized.remoteDays > 3650) throw new OperationError('INVALID_SETTINGS', 'Remote retention must be keep-all or between 7 and 3650 days.');
  return {
    enabled: normalized.enabled,
    intervalMinutes: normalized.intervalMinutes,
    cleanupEnabled: normalized.cleanupEnabled,
    localRetention: normalized.localRetention,
    localFullDays: normalized.localFullDays,
    localDailyDays: normalized.localDailyDays,
    localMonthlyMonths: normalized.localMonthlyMonths,
    failedCheckpointDays: normalized.failedCheckpointDays,
    remoteRetention: normalized.remoteRetention,
    remoteDays: normalized.remoteDays,
  };
}

export class Store {
  constructor(path) {
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=DELETE; CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK(id=1), json TEXT NOT NULL); CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, kind TEXT NOT NULL, state TEXT NOT NULL, created_at INTEGER NOT NULL, json TEXT NOT NULL); CREATE TABLE IF NOT EXISTS snapshots (id TEXT PRIMARY KEY, created_at INTEGER NOT NULL, json TEXT NOT NULL); CREATE TABLE IF NOT EXISTS maintenance (id INTEGER PRIMARY KEY CHECK(id=1), json TEXT NOT NULL); CREATE TABLE IF NOT EXISTS lease (id INTEGER PRIMARY KEY CHECK(id=1), owner TEXT NOT NULL, expires INTEGER NOT NULL);');
    this.owner = randomUUID();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const lease = this.db.prepare('SELECT * FROM lease WHERE id=1').get();
      if (lease && lease.expires > Date.now()) throw new OperationError('INSTANCE_RUNNING', 'Another backup manager is already running.', 409);
      this.db.prepare('INSERT OR REPLACE INTO lease(id,owner,expires) VALUES(1,?,?)').run(this.owner, Date.now() + 60000);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); this.db.close(); throw error; }
    this.timer = setInterval(() => {
      const result = this.db.prepare('UPDATE lease SET expires=? WHERE id=1 AND owner=?').run(Date.now() + 60000, this.owner);
      if (result.changes !== 1) process.exit(1);
    }, 15000);
    this.timer.unref();
    for (const job of this.jobs()) {
      if (['queued', 'running'].includes(job.state)) this.saveJob({ ...job, state: 'interrupted', finishedAt: Date.now(), error: 'MANAGER_RESTARTED' });
    }
    const settings = this.db.prepare('SELECT json FROM settings WHERE id=1').get();
    if (!settings) this.setSettings(DEFAULT_SETTINGS);
    else {
      const current = JSON.parse(settings.json);
      if (current.cleanupEnabled == null) this.setSettings({ ...current, cleanupEnabled: true, localRetention: 'tiered' });
    }
  }

  settings() { return JSON.parse(this.db.prepare('SELECT json FROM settings WHERE id=1').get().json); }
  setSettings(value) {
    const settings = validateSettings(value);
    this.db.prepare('INSERT OR REPLACE INTO settings(id,json) VALUES(1,?)').run(JSON.stringify(settings));
    return settings;
  }
  saveJob(job) { this.db.prepare('INSERT OR REPLACE INTO jobs(id,kind,state,created_at,json) VALUES(?,?,?,?,?)').run(job.id, job.kind, job.state, job.createdAt, JSON.stringify(job)); return job; }
  job(id) { const row = this.db.prepare('SELECT json FROM jobs WHERE id=?').get(id); return row ? JSON.parse(row.json) : null; }
  jobs(limit = 100) { return this.db.prepare('SELECT json FROM jobs ORDER BY created_at DESC LIMIT ?').all(limit).map((row) => JSON.parse(row.json)); }
  saveSnapshot(snapshot) { if (!validSnapshotId(snapshot.id)) throw new OperationError('INVALID_SNAPSHOT', 'The repository returned an invalid snapshot ID.'); this.db.prepare('INSERT OR REPLACE INTO snapshots(id,created_at,json) VALUES(?,?,?)').run(snapshot.id, snapshot.createdAt, JSON.stringify(snapshot)); return snapshot; }
  snapshot(id) { const row = this.db.prepare('SELECT json FROM snapshots WHERE id=?').get(id); return row ? JSON.parse(row.json) : null; }
  snapshots(limit = 100) {
    const rows = limit == null
      ? this.db.prepare('SELECT json FROM snapshots ORDER BY created_at DESC').all()
      : this.db.prepare('SELECT json FROM snapshots ORDER BY created_at DESC LIMIT ?').all(limit);
    return rows.map((row) => JSON.parse(row.json));
  }
  maintenance() {
    const row = this.db.prepare('SELECT json FROM maintenance WHERE id=1').get();
    return row ? JSON.parse(row.json) : {};
  }
  setMaintenance(value) {
    this.db.prepare('INSERT OR REPLACE INTO maintenance(id,json) VALUES(1,?)').run(JSON.stringify(value));
    return value;
  }
  close() { clearInterval(this.timer); this.db.prepare('DELETE FROM lease WHERE id=1 AND owner=?').run(this.owner); this.db.close(); }
}
