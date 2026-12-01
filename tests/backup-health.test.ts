import { describe, it, expect } from 'vitest';
import { evaluateBackupHealth, backupAlerts, LOW_DISK_WARNING_BYTES } from '../src/lib/backup-health';

const now = new Date('2026-12-01T12:00:00Z');
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600 * 1000).toISOString();
const GB = 1024 ** 3;
const judge = (status: Parameters<typeof evaluateBackupHealth>[0]['status'], free: [number | null, number | null] = [50 * GB, 50 * GB]) =>
  evaluateBackupHealth({ status, now, intervalHours: 24, freeBytesDatabase: free[0], freeBytesBackups: free[1] });

describe('backup health', () => {
  it('is healthy after a recent successful backup', () => {
    const h = judge({ lastAttemptAt: hoursAgo(3), lastSuccessAt: hoursAgo(3), lastError: null });
    expect(h.level).toBe('ok');
    expect(h.issues).toEqual([]);
    expect(h.headline).toBe('Last backup 3 hours ago');
  });
  it('is critical when no backup exists at all', () => {
    expect(judge(null)).toMatchObject({ state: 'never', level: 'critical' });
    expect(judge({ lastAttemptAt: hoursAgo(1), lastError: 'disk full' }).issues[0].detail).toContain('disk full');
  });
  it('is critical when the latest attempt failed, and says when the last good one was', () => {
    const h = judge({ lastAttemptAt: hoursAgo(1), lastSuccessAt: hoursAgo(25), lastError: 'folder not reachable' });
    expect(h).toMatchObject({ state: 'failed', level: 'critical' });
    expect(h.issues[0].detail).toContain('folder not reachable');
    expect(h.issues[0].detail).toContain('25 hours ago');
  });
  it('a later success clears an earlier error', () => {
    expect(judge({ lastAttemptAt: hoursAgo(1), lastSuccessAt: hoursAgo(1), lastError: null }).level).toBe('ok');
  });
  it('warns when backups are overdue and goes critical after a week', () => {
    expect(judge({ lastAttemptAt: hoursAgo(40), lastSuccessAt: hoursAgo(40) })).toMatchObject({ state: 'stale', level: 'warning' });
    expect(judge({ lastAttemptAt: hoursAgo(30), lastSuccessAt: hoursAgo(30) }).level).toBe('ok'); // within 1.5 intervals is fine
    expect(judge({ lastAttemptAt: hoursAgo(24 * 8), lastSuccessAt: hoursAgo(24 * 8) }).level).toBe('critical');
  });
  it('warns on low disk space, critical when nearly full, for either drive', () => {
    const ok = { lastAttemptAt: hoursAgo(2), lastSuccessAt: hoursAgo(2) };
    expect(judge(ok, [LOW_DISK_WARNING_BYTES - 1, 50 * GB])).toMatchObject({ state: 'disk-low', level: 'warning' });
    expect(judge(ok, [100 * 1024 ** 2, 50 * GB]).level).toBe('critical');
    expect(judge(ok, [50 * GB, 500 * 1024 ** 2]).issues[0].title).toContain('backup drive');
    expect(judge(ok, [null, null]).level).toBe('ok'); // unknown is not an alarm
  });
  it('turns issues into bell alerts that open Settings', () => {
    const alerts = backupAlerts(judge(null));
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ severity: 'critical', view: 'settings' });
  });
});
