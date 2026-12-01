// Turns the backup status file the server bundle writes (see
// scripts/server-bundle/bundle-safety.js) into something an admin can act on:
// is the last backup recent, did it fail, is the disk running out.
// Pure — the API route reads the file and the disk, this only judges.
import type { Alert } from './notifications';

export interface BackupStatusFile {
  lastAttemptAt?: string;
  lastSuccessAt?: string | null;
  lastError?: string | null;
  backupDir?: string;
  keep?: number;
  lastBackupName?: string;
  lastBackupBytes?: number;
  lastMethod?: string;
}

export type BackupState = 'ok' | 'never' | 'failed' | 'stale' | 'disk-low';

export interface BackupHealth {
  state: BackupState;
  /** 'critical' = act now, 'warning' = look at it soon, 'ok' = nothing to do */
  level: 'ok' | 'warning' | 'critical';
  headline: string;
  lastSuccessAt: string | null;
  hoursSinceBackup: number | null;
  issues: { id: string; level: 'warning' | 'critical'; title: string; detail: string }[];
}

const HOUR = 3600 * 1000;
export const LOW_DISK_WARNING_BYTES = 1024 ** 3; // 1 GB
export const LOW_DISK_CRITICAL_BYTES = 200 * 1024 ** 2; // 200 MB

const mb = (b: number) => (b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} GB` : `${Math.round(b / 1024 ** 2)} MB`);
const ago = (hours: number) => (hours < 1 ? 'less than an hour ago' : hours < 48 ? `${Math.floor(hours)} hours ago` : `${Math.floor(hours / 24)} days ago`);

export function evaluateBackupHealth(input: {
  status: BackupStatusFile | null;
  now: Date;
  intervalHours: number;
  /** free space on the drive holding the database, and on the drive holding the backups (null = unknown) */
  freeBytesDatabase: number | null;
  freeBytesBackups: number | null;
}): BackupHealth {
  const { status, now, intervalHours } = input;
  const issues: BackupHealth['issues'] = [];
  const lastSuccess = status?.lastSuccessAt ? Date.parse(status.lastSuccessAt) : NaN;
  const lastAttempt = status?.lastAttemptAt ? Date.parse(status.lastAttemptAt) : NaN;
  const hours = Number.isFinite(lastSuccess) ? (now.getTime() - lastSuccess) / HOUR : null;

  let state: BackupState = 'ok';
  if (hours === null) {
    state = 'never';
    issues.push({ id: 'backup-never', level: 'critical', title: 'No backup has been made yet', detail: status?.lastError ? `The last attempt failed: ${status.lastError}` : 'The server has not saved a backup. Restart it, and check the backups folder is reachable.' });
  } else {
    const failedSince = !!status?.lastError && Number.isFinite(lastAttempt) && lastAttempt > lastSuccess;
    if (failedSince) {
      state = 'failed';
      issues.push({ id: 'backup-failed', level: 'critical', title: 'The last backup failed', detail: `${status!.lastError} (last good backup ${ago(hours)})` });
    } else if (hours > intervalHours * 1.5) {
      state = 'stale';
      issues.push({ id: 'backup-stale', level: hours > 24 * 7 ? 'critical' : 'warning', title: 'Backups are out of date', detail: `The last backup was ${ago(hours)}. They should happen every ${intervalHours === 24 ? 'day' : `${intervalHours} hours`}.` });
    }
  }

  const disks: [string, number | null][] = [['the computer', input.freeBytesDatabase], ['the backup drive', input.freeBytesBackups]];
  for (const [label, free] of disks) {
    if (free === null) continue;
    if (free < LOW_DISK_WARNING_BYTES) {
      if (state === 'ok') state = 'disk-low';
      issues.push({
        id: label === 'the computer' ? 'disk-low' : 'backup-disk-low',
        level: free < LOW_DISK_CRITICAL_BYTES ? 'critical' : 'warning',
        title: `Low disk space on ${label}`,
        detail: `Only ${mb(free)} left. When the disk is full the system cannot save sales or make backups — free some space.`,
      });
    }
  }

  const level = issues.some((i) => i.level === 'critical') ? 'critical' : issues.length ? 'warning' : 'ok';
  const headline = level === 'ok' ? `Last backup ${ago(hours as number)}` : issues[0].title;
  return { state, level, headline, lastSuccessAt: Number.isFinite(lastSuccess) ? new Date(lastSuccess).toISOString() : null, hoursSinceBackup: hours, issues };
}

/** The bell entries for an admin (the same shape as every other alert). */
export function backupAlerts(health: BackupHealth): Alert[] {
  return health.issues.map((i) => ({
    id: i.id,
    severity: i.level,
    title: i.title,
    detail: i.detail,
    count: 1,
    items: [],
    view: 'settings' as const,
  }));
}
