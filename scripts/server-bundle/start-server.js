// Runs inside the portable server bundle (see .github/workflows/release.yml
// and docs/offline-deployment.md) using the bundled node.exe — nothing here
// needs Node.js to already be installed on the machine, and nothing here
// ever reaches the internet.
//
// Responsibilities:
//   - First run: copy template.db -> db/custom.db, generate and persist
//     JWT_SECRET/FIELD_ENCRYPTION_KEY (these must stay stable across
//     restarts — regenerating them would invalidate sessions and break
//     decryption of already-encrypted payroll data).
//   - Every start: bring an existing database up to date with this release
//     (ensure-schema.js) — adds any new tables after taking a backup, so a
//     pharmacy upgrading in place doesn't hit "no such table".
//   - Print the LAN address so the operator knows what to type into each
//     desktop client's "Change Server" screen.
//   - Spawn the actual Next.js standalone server, bound to 0.0.0.0 so
//     other computers on the network can reach it, not just this one.
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const safety = require('./bundle-safety');

const ROOT = __dirname;
const APP_DIR = path.join(ROOT, 'app');
const DB_DIR = path.join(ROOT, 'db');
const DB_PATH = path.join(DB_DIR, 'custom.db');
const TEMPLATE_DB_PATH = path.join(ROOT, 'template.db');
const CONFIG_PATH = path.join(ROOT, 'config.json');
const STATUS_PATH = path.join(DB_DIR, 'backup-status.json');
const ALLOW_NEW_SECRETS = process.argv.includes('--accept-new-secrets');

function newConfig() {
  return {
    port: 3210,
    jwtSecret: crypto.randomBytes(48).toString('hex'),
    fieldEncryptionKey: crypto.randomBytes(48).toString('hex'),
    // Gates the /admin/licenses panel (see src/app/api/v1/admin/
    // license-tokens/route.ts) — separate from JWT_SECRET so pharmacy
    // staff logins can never mint license tokens themselves. Shown
    // once below, when first generated, rather than requiring anyone
    // to open this file by hand — but NOT reprinted on every
    // subsequent start (see show-license-secret.bat for that), since
    // a secret that reappears in this console on every boot is more
    // exposure than necessary (screen-shares, remote desktop,
    // photos, screenshots — all of which have actually happened
    // during this app's own development).
    licenseAdminSecret: crypto.randomBytes(32).toString('hex'),
  };
}

// Never invents new secrets next to an existing database: a missing or
// damaged config.json there is a STOP (see bundle-safety.js), because new
// keys would log everyone out and make the encrypted payroll data unreadable.
function loadOrCreateConfig() {
  const inspected = safety.inspectConfig(CONFIG_PATH);
  const decision = safety.startupDecision({
    configState: inspected.state,
    dbExists: fs.existsSync(DB_PATH),
    allowNewSecrets: ALLOW_NEW_SECRETS,
  });

  if (decision.action === 'refuse') {
    // Keep the damaged file rather than overwrite it, and point at the
    // newest backup, which carries its own copy of config.json.
    const latest = safety.latestBackupPath(path.join(ROOT, 'backups'));
    console.error(safety.refusalMessage({ reason: decision.reason, detail: inspected.reason, latestBackup: latest }));
    process.exit(1);
  }

  if (decision.action === 'use') {
    const config = inspected.config;
    // Upgrade path: a bundle started before this field existed won't have
    // it yet — add it in place rather than requiring a fresh install.
    let isNewLicenseSecret = false;
    if (!config.licenseAdminSecret) {
      config.licenseAdminSecret = crypto.randomBytes(32).toString('hex');
      fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
      isNewLicenseSecret = true;
    }
    return { config, isNewLicenseSecret };
  }

  if (decision.forced && fs.existsSync(CONFIG_PATH)) {
    const aside = CONFIG_PATH + '.damaged-' + Date.now();
    fs.renameSync(CONFIG_PATH, aside);
    console.log('The old config.json was kept as ' + path.basename(aside));
  }
  const config = newConfig();
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
  return { config, isNewLicenseSecret: true };
}

function ensureDatabase() {
  fs.mkdirSync(DB_DIR, { recursive: true });
  if (!fs.existsSync(DB_PATH)) {
    if (!fs.existsSync(TEMPLATE_DB_PATH)) {
      console.error(`Could not find template.db at ${TEMPLATE_DB_PATH}. This bundle was not built correctly.`);
      process.exit(1);
    }
    fs.copyFileSync(TEMPLATE_DB_PATH, DB_PATH);
    console.log('Created a new database at db\\custom.db');
  }
}

function getLanAddress() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return null;
}

const { config, isNewLicenseSecret } = loadOrCreateConfig();
ensureDatabase();

const ip = getLanAddress();
console.log('');
console.log('========================================================');
console.log('  Bizness-Ph-OS server starting...');
console.log('');
console.log(`  On this computer:        http://localhost:${config.port}`);
console.log(
  ip
    ? `  From other computers:    http://${ip}:${config.port}`
    : '  Could not detect a network address — check this computer is connected to the network.'
);
console.log('');
console.log('  Enter the "other computers" address into each desktop');
console.log('  app\u2019s "Change Server" screen to connect it to this one.');
console.log('========================================================');
console.log('');
if (isNewLicenseSecret) {
  console.log('  License admin panel: http://localhost:' + config.port + '/admin/licenses');
  console.log('  Secret (enter this on that page) \u2014 shown ONLY this once:');
  console.log('    ' + config.licenseAdminSecret);
  console.log('  Copy it somewhere safe now (a password manager, not a');
  console.log('  sticky note). It will NOT be printed again on future');
  console.log('  starts \u2014 run show-license-secret.bat if you need it');
  console.log('  again later. Treat it like a password: whoever has it');
  console.log('  can generate license tokens for new pharmacies.');
} else {
  console.log('  License admin panel: http://localhost:' + config.port + '/admin/licenses');
  console.log('  (run show-license-secret.bat if you need the secret again)');
}
console.log('========================================================');
console.log('');
console.log('Backups: ' + safety.settingsFrom(config, ROOT).backupDir + '  (a copy is taken at every start and then daily)');
console.log('Leave this window open while staff are using the system.');
console.log('Closing it will shut the server down for everyone connected.');
console.log('');

let backupRunning = false;
async function runBackupIfDue(settings, { atStartup }) {
  if (backupRunning) return;
  const now = new Date();
  const status = safety.readStatus(STATUS_PATH);
  // At startup, back up unless one was taken in the last hour (restarting
  // all day shouldn't fill the folder); while running, once per interval.
  const due = atStartup
    ? !status || !status.lastSuccessAt || now - Date.parse(status.lastSuccessAt) >= 60 * 60 * 1000
    : safety.isBackupDue(status, now, settings.intervalMs);
  if (!due) return;
  backupRunning = true;
  let prisma;
  try {
    // At startup nothing else has the file open, so a plain copy is exact;
    // while the server is running, ask SQLite itself for a clean snapshot.
    let snapshot;
    if (!atStartup) {
      const { PrismaClient } = require(path.join(APP_DIR, 'node_modules', '@prisma', 'client'));
      prisma = new PrismaClient({ datasourceUrl: `file:${DB_PATH}` });
      snapshot = safety.makeLiveSnapshot(prisma);
    }
    const result = await safety.createBackup({ dbPath: DB_PATH, configPath: CONFIG_PATH, backupDir: settings.backupDir, statusPath: STATUS_PATH, keep: settings.keep, now, snapshot });
    if (result.ok) console.log(`Backup saved: ${result.path}`);
    else console.error(`WARNING: backup failed — ${result.error}`);
  } catch (err) {
    console.error('WARNING: backup failed — ' + (err && err.message ? err.message : err));
  } finally {
    if (prisma) await prisma.$disconnect().catch(() => {});
    backupRunning = false;
  }
}

async function upgradeThenStart() {
  // Upgrade BEFORE the server (and its database engine) opens the file.
  try {
    const { PrismaClient } = require(path.join(APP_DIR, 'node_modules', '@prisma', 'client'));
    process.env.DATABASE_URL = `file:${DB_PATH}`;
    const prisma = new PrismaClient();
    try {
      await require('./ensure-schema').upgradeDatabase({ dbPath: DB_PATH, prisma });
    } finally {
      await prisma.$disconnect();
    }
  } catch (err) {
    console.error('');
    console.error('Could not bring the database up to date, so the server was NOT started.');
    console.error('Your data has not been changed.');
    console.error('Reason: ' + (err && err.message ? err.message : err));
    console.error('');
    process.exit(1);
  }

  const backupSettings = safety.settingsFrom(config, ROOT);
  await runBackupIfDue(backupSettings, { atStartup: true });
  setInterval(() => { runBackupIfDue(backupSettings, { atStartup: false }); }, 60 * 60 * 1000).unref();

  const child = spawn(process.execPath, [path.join(APP_DIR, 'server.js')], {
    cwd: APP_DIR,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(config.port),
      HOSTNAME: '0.0.0.0',
      DATABASE_URL: `file:${DB_PATH}`,
      JWT_SECRET: config.jwtSecret,
      FIELD_ENCRYPTION_KEY: config.fieldEncryptionKey,
      LICENSE_ADMIN_SECRET: config.licenseAdminSecret,
      // read by /api/v1/system/backup-status so admins can see backup health
      BACKUP_STATUS_FILE: STATUS_PATH,
      BACKUP_DIR: backupSettings.backupDir,
      BACKUP_INTERVAL_HOURS: String(backupSettings.intervalMs / 3600000),
    },
    stdio: 'inherit',
  });

  child.on('exit', (code) => process.exit(code ?? 0));
  process.on('SIGINT', () => child.kill());
  process.on('SIGTERM', () => child.kill());
}

upgradeThenStart();
