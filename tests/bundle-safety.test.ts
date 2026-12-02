import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { PrismaClient } from '@prisma/client';
import { dbFilePath } from '../src/lib/db-file';

// The server bundle's launcher must (1) never invent new secrets next to an
// existing database and (2) keep verified, pruned backups of database + config.
const require = createRequire(import.meta.url);
const safety = require('../scripts/server-bundle/bundle-safety.js');

let dir: string;
let dbPath: string;
let configPath: string;
let statusPath: string;
let backupDir: string;
const goodConfig = { jwtSecret: 'j'.repeat(64), fieldEncryptionKey: 'f'.repeat(64) };
const plenty = () => 1024 ** 4;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bundle-safety-'));
  fs.mkdirSync(path.join(dir, 'db'));
  dbPath = path.join(dir, 'db', 'custom.db');
  configPath = path.join(dir, 'config.json');
  statusPath = path.join(dir, 'db', 'backup-status.json');
  backupDir = path.join(dir, 'backups');
  fs.writeFileSync(dbPath, Buffer.concat([Buffer.from('SQLite format 3\u0000', 'latin1'), Buffer.alloc(4096, 1)]));
  fs.writeFileSync(configPath, JSON.stringify(goodConfig));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const at = (min: number) => new Date(2026, 11, 1, 8, min, 0);
const backup = (over: Record<string, unknown> = {}) =>
  safety.createBackup({ dbPath, configPath, backupDir, statusPath, keep: 3, now: at(0), freeBytes: plenty, ...over });

describe('safe start', () => {
  it('reads a good config, and tells missing, unreadable JSON and incomplete apart', () => {
    expect(safety.inspectConfig(configPath).state).toBe('ok');
    expect(safety.inspectConfig(path.join(dir, 'nope.json')).state).toBe('missing');
    fs.writeFileSync(configPath, '{ not json');
    expect(safety.inspectConfig(configPath).state).toBe('corrupt');
    fs.writeFileSync(configPath, JSON.stringify({ jwtSecret: 'short' }));
    expect(safety.inspectConfig(configPath)).toMatchObject({ state: 'corrupt' });
    fs.writeFileSync(configPath, '');
    expect(safety.inspectConfig(configPath).state).toBe('corrupt');
  });
  it('only creates new secrets on a genuinely fresh install', () => {
    expect(safety.startupDecision({ configState: 'missing', dbExists: false })).toEqual({ action: 'create' });
    expect(safety.startupDecision({ configState: 'ok', dbExists: true })).toEqual({ action: 'use' });
  });
  it('refuses to start over existing data with a missing or damaged config', () => {
    expect(safety.startupDecision({ configState: 'missing', dbExists: true })).toMatchObject({ action: 'refuse', reason: 'missing' });
    expect(safety.startupDecision({ configState: 'corrupt', dbExists: true })).toMatchObject({ action: 'refuse', reason: 'damaged' });
    expect(safety.startupDecision({ configState: 'corrupt', dbExists: false })).toMatchObject({ action: 'refuse', reason: 'damaged' });
  });
  it('lets the owner knowingly start over with --accept-new-secrets', () => {
    expect(safety.startupDecision({ configState: 'corrupt', dbExists: true, allowNewSecrets: true })).toMatchObject({ action: 'create', forced: true });
  });
  it('the refusal points at the latest backup and the override', () => {
    const msg = safety.refusalMessage({ reason: 'damaged', detail: 'it is empty', latestBackup: path.join(dir, 'backups', 'backup-x') });
    expect(msg).toContain('NOT started');
    expect(msg).toContain('config.json');
    expect(msg).toContain('--accept-new-secrets');
  });
});

describe('backups', () => {
  it('saves the database and config.json together and records success', async () => {
    const r = await backup();
    expect(r.ok).toBe(true);
    const folder = path.join(backupDir, r.name);
    expect(fs.readFileSync(path.join(folder, 'custom.db'))).toEqual(fs.readFileSync(dbPath));
    expect(JSON.parse(fs.readFileSync(path.join(folder, 'config.json'), 'utf8'))).toEqual(goodConfig);
    expect(r.name).toBe('backup-2026-12-01_080000');
    const status = safety.readStatus(statusPath);
    expect(status).toMatchObject({ lastError: null, lastBackupName: r.name, backupDir });
    expect(new Date(status.lastSuccessAt).getTime()).toBe(at(0).getTime());
  });
  it('keeps only the newest N backups', async () => {
    for (let i = 0; i < 6; i++) await backup({ now: new Date(2026, 11, 1 + i, 8, 0, 0) });
    expect(safety.listBackups(backupDir)).toEqual([
      'backup-2026-12-04_080000', 'backup-2026-12-05_080000', 'backup-2026-12-06_080000',
    ]);
  });
  it('never prunes below a safe minimum, whatever "keep" says', async () => {
    for (let i = 0; i < 5; i++) await backup({ keep: 1, now: new Date(2026, 11, 1 + i, 8, 0, 0) });
    expect(safety.listBackups(backupDir)).toHaveLength(3);
  });
  it('a failed backup leaves earlier ones alone, records why, and leaves no half-made folder', async () => {
    await backup();
    const r = await backup({ now: at(5), snapshot: async () => { throw new Error('disk exploded'); } });
    expect(r).toMatchObject({ ok: false, error: 'disk exploded' });
    expect(safety.listBackups(backupDir)).toHaveLength(1);
    expect(fs.readdirSync(backupDir).filter((n) => n.startsWith('.tmp-'))).toEqual([]);
    const status = safety.readStatus(statusPath);
    expect(status.lastError).toBe('disk exploded');
    expect(new Date(status.lastSuccessAt).getTime()).toBe(at(0).getTime()); // last GOOD backup still recorded
  });
  it('rejects a copy that is not a real SQLite file', async () => {
    const r = await backup({ snapshot: async (_from: string, to: string) => { fs.writeFileSync(to, 'garbage'); return 'copy'; } });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('did not verify');
    expect(safety.listBackups(backupDir)).toHaveLength(0);
  });
  it('refuses to start a backup that the disk cannot hold', async () => {
    const r = await backup({ freeBytes: () => 1024 });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('not enough free space');
  });
  it('reports a missing database instead of crashing', async () => {
    fs.rmSync(dbPath);
    expect((await backup()).error).toContain('not found');
  });
  it('is due when never done, or older than the interval', () => {
    const hr = 3600 * 1000;
    expect(safety.isBackupDue(null, at(0), 24 * hr)).toBe(true);
    expect(safety.isBackupDue({ lastSuccessAt: at(0).toISOString() }, new Date(at(0).getTime() + 23 * hr), 24 * hr)).toBe(false);
    expect(safety.isBackupDue({ lastSuccessAt: at(0).toISOString() }, new Date(at(0).getTime() + 24 * hr), 24 * hr)).toBe(true);
  });
  it('reads backupDir / keep / interval from config with safe defaults', () => {
    expect(safety.settingsFrom({}, dir)).toMatchObject({ backupDir: path.join(dir, 'backups'), keep: 14, intervalMs: 24 * 3600 * 1000 });
    expect(safety.settingsFrom({ backupDir: 'E:\\Backups', backupKeep: 1, backupIntervalHours: 6 }, dir)).toMatchObject({ keep: 3, intervalMs: 6 * 3600 * 1000 });
  });
  it('finds the latest backup folder', async () => {
    await backup({ now: at(0) });
    const r = await backup({ now: at(9) });
    expect(safety.latestBackupPath(backupDir)).toBe(path.join(backupDir, r.name));
    expect(safety.latestBackupPath(path.join(dir, 'empty'))).toBeNull();
  });
});

describe('restoring a backup', () => {
  const safeDir = () => path.join(dir, 'before-restore');
  it('puts the backup database and config back, keeping a safety copy of what was there', async () => {
    const b = await backup();
    fs.writeFileSync(dbPath, Buffer.concat([Buffer.from('SQLite format 3\u0000', 'latin1'), Buffer.alloc(100, 9)]));
    fs.writeFileSync(configPath, JSON.stringify({ ...goodConfig, port: 4000 }));
    fs.writeFileSync(dbPath + '-wal', 'stale');
    const r = safety.restoreBackup({ backupPath: b.path, dbPath, configPath, safeDir: safeDir(), now: at(30) });
    expect(fs.readFileSync(dbPath)).toEqual(fs.readFileSync(path.join(b.path, 'custom.db')));
    expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).toEqual(goodConfig);
    expect(fs.existsSync(dbPath + '-wal')).toBe(false);
    expect(fs.readFileSync(path.join(r.savedTo, 'custom.db'))[20]).toBe(9); // the replaced data is kept
    expect(JSON.parse(fs.readFileSync(path.join(r.savedTo, 'config.json'), 'utf8')).port).toBe(4000);
  });
  it('works when the live files are gone entirely', async () => {
    const b = await backup();
    fs.rmSync(dbPath);
    fs.rmSync(configPath);
    safety.restoreBackup({ backupPath: b.path, dbPath, configPath, safeDir: safeDir() });
    expect(safety.inspectConfig(configPath).state).toBe('ok');
    expect(fs.existsSync(dbPath)).toBe(true);
  });
  it('refuses a backup with no config.json, a bad database, or a damaged config, changing nothing', async () => {
    const b = await backup();
    const before = fs.readFileSync(dbPath);
    fs.rmSync(path.join(b.path, 'config.json'));
    expect(() => safety.restoreBackup({ backupPath: b.path, dbPath, configPath, safeDir: safeDir() })).toThrow(/no config\.json/);
    fs.writeFileSync(path.join(b.path, 'config.json'), '{ nope');
    expect(() => safety.restoreBackup({ backupPath: b.path, dbPath, configPath, safeDir: safeDir() })).toThrow(/damaged/);
    fs.writeFileSync(path.join(b.path, 'config.json'), JSON.stringify(goodConfig));
    fs.writeFileSync(path.join(b.path, 'custom.db'), 'garbage');
    expect(() => safety.restoreBackup({ backupPath: b.path, dbPath, configPath, safeDir: safeDir() })).toThrow(/valid custom\.db/);
    expect(fs.readFileSync(dbPath)).toEqual(before);
    expect(() => safety.restoreBackup({ backupPath: dir, dbPath, configPath, safeDir: safeDir() })).toThrow(/not a backup folder/);
  });
});

describe('live snapshot of a running database', () => {
  it('uses SQLite itself to copy a real database, and the copy holds the data', async () => {
    const live = path.join(dir, 'db', 'live.db');
    fs.copyFileSync(dbFilePath(), live);
    const prisma = new PrismaClient({ datasourceUrl: 'file:' + live });
    try {
      const roles = await prisma.role.count();
      const r = await safety.createBackup({ dbPath: live, configPath, backupDir, statusPath, keep: 3, now: at(0), freeBytes: plenty, snapshot: safety.makeLiveSnapshot(prisma) });
      expect(r.ok).toBe(true);
      expect(r.method).toBe('vacuum');
      const copy = new PrismaClient({ datasourceUrl: 'file:' + path.join(r.path, 'custom.db') });
      try {
        expect(await copy.role.count()).toBe(roles);
      } finally {
        await copy.$disconnect();
      }
    } finally {
      await prisma.$disconnect();
    }
  });
});
