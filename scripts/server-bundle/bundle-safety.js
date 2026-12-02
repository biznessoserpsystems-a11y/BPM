// Safety net for the portable server bundle (used by start-server.js, runs on
// the bundled node.exe — no npm packages, no internet).
//
//  1. Safe start: never quietly invent new secrets when a database already
//     exists. A fresh config.json means every login is invalidated and the
//     encrypted payroll fields can no longer be read, so a missing/damaged
//     config.json next to real data is a STOP, not a "carry on".
//  2. Automatic backups: a consistent copy of the database plus config.json
//     (they only make sense together), kept for the last N backups, written
//     to a folder the owner can point at another drive.
//
// Everything here takes its paths and clock as arguments so it can be tested
// without a real bundle (tests/bundle-safety.test.ts).
const fs = require('fs');
const path = require('path');

const HOUR = 3600 * 1000;
const DEFAULTS = { backupKeep: 14, backupIntervalHours: 24, minKeep: 3 };
const BACKUP_NAME = /^backup-\d{4}-\d{2}-\d{2}_\d{6}$/;
const SQLITE_MAGIC = 'SQLite format 3\u0000';

// ---------------------------------------------------------------- safe start

/** Looks at config.json without changing anything. */
function inspectConfig(configPath) {
  let raw;
  try {
    raw = fs.readFileSync(configPath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return { state: 'missing' };
    return { state: 'unreadable', reason: err && err.message ? err.message : String(err) };
  }
  let config;
  try {
    config = JSON.parse(raw);
  } catch (err) {
    return { state: 'corrupt', reason: 'it is not valid JSON (' + err.message + ')' };
  }
  if (!config || typeof config !== 'object') return { state: 'corrupt', reason: 'it is empty' };
  const missing = ['jwtSecret', 'fieldEncryptionKey'].filter((k) => typeof config[k] !== 'string' || config[k].length < 32);
  if (missing.length) return { state: 'corrupt', reason: 'it is missing ' + missing.join(' and ') };
  return { state: 'ok', config };
}

/**
 * What start-server should do. `allowNewSecrets` is the owner's explicit,
 * typed-in decision (start-server.bat --accept-new-secrets) to start over
 * with fresh secrets even though a database exists.
 */
function startupDecision({ configState, dbExists, allowNewSecrets }) {
  if (configState === 'ok') return { action: 'use' };
  if (configState === 'missing' && !dbExists) return { action: 'create' };
  if (allowNewSecrets) return { action: 'create', forced: true };
  const damaged = configState !== 'missing';
  return { action: 'refuse', reason: damaged ? 'damaged' : 'missing' };
}

function refusalMessage({ reason, detail, latestBackup }) {
  const lines = [
    '',
    '========================================================',
    '  The server was NOT started — your data has not been changed.',
    '========================================================',
    reason === 'damaged'
      ? '  config.json exists but cannot be used' + (detail ? ' (' + detail + ').' : '.')
      : '  config.json is missing, but a database from an earlier run exists.',
    '',
    '  config.json holds the keys that unlock your logins and the',
    '  encrypted payroll data. Starting with brand-new keys would log',
    '  everybody out and make that data unreadable, so this was stopped.',
    '',
  ];
  if (latestBackup) {
    lines.push('  A copy of config.json was saved with your latest backup:');
    lines.push('    ' + path.join(latestBackup, 'config.json'));
    lines.push('  Copy it next to start-server.bat (replacing the damaged one),');
    lines.push('  then start the server again.');
  } else {
    lines.push('  Restore config.json from wherever you keep your backups (it is');
    lines.push('  saved inside every backup folder), then start the server again.');
  }
  lines.push('');
  lines.push('  Only if you are SURE no backup exists and you accept that all');
  lines.push('  users are logged out and encrypted payroll data is lost, run:');
  lines.push('    start-server.bat --accept-new-secrets');
  lines.push('');
  return lines.join('\n');
}

// ------------------------------------------------------------------- backups

function settingsFrom(config, root) {
  const keep = Number.isFinite(config.backupKeep) ? Math.max(DEFAULTS.minKeep, Math.floor(config.backupKeep)) : DEFAULTS.backupKeep;
  const hours = Number.isFinite(config.backupIntervalHours) && config.backupIntervalHours > 0 ? config.backupIntervalHours : DEFAULTS.backupIntervalHours;
  const dir = typeof config.backupDir === 'string' && config.backupDir.trim() ? path.resolve(root, config.backupDir.trim()) : path.join(root, 'backups');
  return { backupDir: dir, keep, intervalMs: hours * HOUR };
}

const pad = (n) => String(n).padStart(2, '0');
function backupFolderName(now) {
  return `backup-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

function listBackups(backupDir) {
  try {
    return fs.readdirSync(backupDir, { withFileTypes: true }).filter((e) => e.isDirectory() && BACKUP_NAME.test(e.name)).map((e) => e.name).sort();
  } catch {
    return [];
  }
}

function latestBackupPath(backupDir) {
  const all = listBackups(backupDir);
  return all.length ? path.join(backupDir, all[all.length - 1]) : null;
}

/** Deletes the oldest backups beyond `keep`; returns the names removed. */
function pruneBackups(backupDir, keep) {
  const all = listBackups(backupDir);
  const doomed = all.slice(0, Math.max(0, all.length - Math.max(DEFAULTS.minKeep, keep)));
  for (const name of doomed) fs.rmSync(path.join(backupDir, name), { recursive: true, force: true });
  return doomed;
}

function readStatus(statusPath) {
  try {
    return JSON.parse(fs.readFileSync(statusPath, 'utf8'));
  } catch {
    return null;
  }
}
function writeStatus(statusPath, status) {
  fs.mkdirSync(path.dirname(statusPath), { recursive: true });
  fs.writeFileSync(statusPath, JSON.stringify(status, null, 2));
}

function isBackupDue(status, now, intervalMs) {
  if (!status || !status.lastSuccessAt) return true;
  const last = Date.parse(status.lastSuccessAt);
  return !Number.isFinite(last) || now.getTime() - last >= intervalMs;
}

function freeBytesOf(dir) {
  let probe = dir;
  while (probe && !fs.existsSync(probe)) {
    const up = path.dirname(probe);
    if (up === probe) break;
    probe = up;
  }
  const s = fs.statfsSync(probe);
  return Number(s.bavail) * Number(s.bsize);
}

function looksLikeSqlite(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(16);
    fs.readSync(fd, buf, 0, 16, 0);
    return buf.toString('latin1') === SQLITE_MAGIC;
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * One backup: database + config.json into backup-<timestamp>/, verified,
 * then old ones pruned. Never throws — the outcome (and any error, in plain
 * words) is recorded in the status file the app shows to admins.
 *
 * `snapshot(dbPath, destPath)` makes the database copy and returns the method
 * used; the default is a plain file copy (safe at startup, before the server
 * has the file open). The running server uses a SQLite VACUUM INTO instead.
 */
async function createBackup({ dbPath, configPath, backupDir, statusPath, keep, now = new Date(), snapshot, freeBytes = freeBytesOf }) {
  const prev = readStatus(statusPath) || {};
  const status = { ...prev, backupDir, keep, lastAttemptAt: now.toISOString() };
  const name = backupFolderName(now);
  const tmp = path.join(backupDir, '.tmp-' + name);
  const final = path.join(backupDir, name);
  try {
    if (!fs.existsSync(dbPath)) throw new Error('the database file was not found, so there was nothing to back up');
    const dbSize = fs.statSync(dbPath).size;
    fs.mkdirSync(backupDir, { recursive: true });
    for (const e of fs.readdirSync(backupDir)) if (e.startsWith('.tmp-')) fs.rmSync(path.join(backupDir, e), { recursive: true, force: true });
    if (fs.existsSync(final)) throw new Error('a backup with this timestamp already exists');
    const free = freeBytes(backupDir);
    if (free < dbSize * 2 + 50 * 1024 * 1024) {
      throw new Error(`not enough free space in ${backupDir} (${Math.round(free / 1048576)} MB free, the database is ${Math.round(dbSize / 1048576)} MB)`);
    }
    fs.mkdirSync(tmp);
    const dest = path.join(tmp, 'custom.db');
    const method = await (snapshot || (async (from, to) => { fs.copyFileSync(from, to); return 'copy'; }))(dbPath, dest);
    if (!fs.existsSync(dest) || fs.statSync(dest).size === 0 || !looksLikeSqlite(dest)) throw new Error('the copy of the database did not verify, so it was discarded');
    if (fs.existsSync(configPath)) fs.copyFileSync(configPath, path.join(tmp, 'config.json'));
    fs.renameSync(tmp, final);
    const removed = pruneBackups(backupDir, keep);
    Object.assign(status, { lastSuccessAt: now.toISOString(), lastError: null, lastBackupName: name, lastBackupBytes: fs.statSync(path.join(final, 'custom.db')).size, lastMethod: method, pruned: removed.length });
    writeStatus(statusPath, status);
    return { ok: true, name, path: final, method, removed };
  } catch (err) {
    fs.rmSync(tmp, { recursive: true, force: true });
    status.lastError = err && err.message ? err.message : String(err);
    try { writeStatus(statusPath, status); } catch { /* the status file is a courtesy; never mask the real error */ }
    return { ok: false, error: status.lastError };
  }
}

/**
 * A consistent snapshot of a LIVE database. SQLite's VACUUM INTO writes a
 * clean copy even while the server is writing; if that is unavailable we
 * fall back to a file copy rather than skip the backup.
 */
function makeLiveSnapshot(prisma) {
  return async (from, to) => {
    try {
      await prisma.$executeRawUnsafe(`VACUUM INTO '${to.replace(/'/g, "''")}'`);
      return 'vacuum';
    } catch {
      fs.rmSync(to, { force: true });
      fs.copyFileSync(from, to);
      return 'copy';
    }
  };
}

/**
 * Puts a backup back: database + config.json from the SAME backup folder.
 * Whatever is there now is first copied to before-restore/<timestamp>/ so a
 * wrong choice can be undone. Throws an Error with a plain-words message.
 */
function restoreBackup({ backupPath, dbPath, configPath, safeDir, now = new Date() }) {
  const srcDb = path.join(backupPath, 'custom.db');
  const srcCfg = path.join(backupPath, 'config.json');
  if (!BACKUP_NAME.test(path.basename(backupPath))) throw new Error('that is not a backup folder');
  if (!fs.existsSync(srcDb) || !looksLikeSqlite(srcDb)) throw new Error('that backup has no valid custom.db, so it was not used');
  if (!fs.existsSync(srcCfg)) throw new Error('that backup has no config.json (an old backup?) — without it the data cannot be unlocked, so it was not used');
  if (inspectConfig(srcCfg).state !== 'ok') throw new Error('the config.json in that backup is damaged, so it was not used');

  const saved = path.join(safeDir, backupFolderName(now).replace('backup-', 'before-restore-'));
  fs.mkdirSync(saved, { recursive: true });
  if (fs.existsSync(dbPath)) fs.copyFileSync(dbPath, path.join(saved, 'custom.db'));
  if (fs.existsSync(configPath)) fs.copyFileSync(configPath, path.join(saved, 'config.json'));

  const tmpDb = dbPath + '.restoring';
  try {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    fs.copyFileSync(srcDb, tmpDb);
    for (const ext of ['-wal', '-shm', '-journal']) fs.rmSync(dbPath + ext, { force: true });
    fs.renameSync(tmpDb, dbPath);
    fs.copyFileSync(srcCfg, configPath);
  } catch (err) {
    fs.rmSync(tmpDb, { force: true });
    if (err && (err.code === 'EBUSY' || err.code === 'EPERM' || err.code === 'EACCES')) {
      throw new Error('a file is in use — stop the server first, then try again (nothing was changed except a safety copy in ' + saved + ')');
    }
    throw err;
  }
  return { savedTo: saved };
}

module.exports = {
  DEFAULTS, inspectConfig, startupDecision, refusalMessage, settingsFrom, backupFolderName, listBackups, latestBackupPath,
  pruneBackups, restoreBackup, readStatus, writeStatus, isBackupDue, createBackup, makeLiveSnapshot, freeBytesOf,
};
