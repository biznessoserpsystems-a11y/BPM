import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import { handleApiError } from '@/lib/api-error';
import { PharmacyServiceError } from '@/lib/errors';
import { getAuthPayload, isAuthError } from '@/lib/auth';
import { evaluateBackupHealth, type BackupStatusFile } from '@/lib/backup-health';

// Is this server's data being backed up? Only meaningful on the portable
// server bundle, whose launcher (scripts/server-bundle/start-server.js) takes
// the backups and tells the app where to find its status through
// BACKUP_STATUS_FILE / BACKUP_DIR. Anywhere else (development, hosted)
// it answers { enabled: false } and the app shows nothing.
//
//   GET /api/v1/system/backup-status      (Admin only)

function freeBytes(target: string | undefined): number | null {
  if (!target) return null;
  try {
    let probe = target;
    while (!fs.existsSync(probe) && path.dirname(probe) !== probe) probe = path.dirname(probe);
    const s = fs.statfsSync(probe);
    return Number(s.bavail) * Number(s.bsize);
  } catch {
    return null;
  }
}

export async function GET(request: NextRequest) {
  try {
    const auth = getAuthPayload(request);
    if (isAuthError(auth)) return auth;
    if (auth.roleName !== 'ADMIN') throw new PharmacyServiceError('Only Admin can view backup status');

    const statusFile = process.env.BACKUP_STATUS_FILE;
    if (!statusFile) return NextResponse.json({ enabled: false });

    let status: BackupStatusFile | null = null;
    try {
      status = JSON.parse(fs.readFileSync(statusFile, 'utf8')) as BackupStatusFile;
    } catch {
      status = null;
    }

    const intervalHours = Number(process.env.BACKUP_INTERVAL_HOURS) > 0 ? Number(process.env.BACKUP_INTERVAL_HOURS) : 24;
    const backupDir = process.env.BACKUP_DIR || status?.backupDir;
    const health = evaluateBackupHealth({
      status,
      now: new Date(),
      intervalHours,
      freeBytesDatabase: freeBytes(path.dirname(statusFile)),
      freeBytesBackups: freeBytes(backupDir),
    });

    return NextResponse.json({
      enabled: true,
      health,
      backupDir: backupDir ?? null,
      keep: status?.keep ?? null,
      lastBackupName: status?.lastBackupName ?? null,
      lastBackupBytes: status?.lastBackupBytes ?? null,
      intervalHours,
    });
  } catch (error) {
    return handleApiError(error);
  }
}
