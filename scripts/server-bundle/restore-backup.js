// Interactive restore, started by restore-backup.bat with the bundled node.exe.
//   restore-backup.bat              list backups, choose one
//   restore-backup.bat --latest     restore the newest without the menu
//   restore-backup.bat --from "E:\Backups"   look for backups in another folder
const fs = require('fs');
const net = require('net');
const path = require('path');
const readline = require('readline');
const safety = require('./bundle-safety');

const ROOT = __dirname;
const DB_PATH = path.join(ROOT, 'db', 'custom.db');
const CONFIG_PATH = path.join(ROOT, 'config.json');
const args = process.argv.slice(2);
const argValue = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined; };

function serverIsRunning(port) {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host: '127.0.0.1' });
    sock.once('connect', () => { sock.destroy(); resolve(true); });
    sock.once('error', () => resolve(false));
    sock.setTimeout(1500, () => { sock.destroy(); resolve(false); });
  });
}
// Reads answers one line at a time. A queue (rather than rl.question) so
// pasted/piped input and slow typing behave the same, and a closed input
// counts as an empty answer = cancel.
const queued = [];
const waiting = [];
let inputClosed = false;
function ask(rl, q) {
  process.stdout.write(q);
  return new Promise((resolve) => {
    if (queued.length) return resolve(queued.shift());
    if (inputClosed) return resolve('');
    waiting.push(resolve);
  });
}
const when = (name) => {
  const m = name.match(/(\d{4})-(\d{2})-(\d{2})_(\d{2})(\d{2})(\d{2})/);
  return new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).toLocaleString();
};

(async () => {
  // config.json may be the very thing that is missing, so read it leniently
  const inspected = safety.inspectConfig(CONFIG_PATH);
  const cfg = inspected.state === 'ok' ? inspected.config : {};
  const dir = argValue('--from') ? path.resolve(argValue('--from')) : safety.settingsFrom(cfg, ROOT).backupDir;
  const port = Number(cfg.port) || 3210;

  console.log('\nRestore a backup\nLooking in: ' + dir + '\n');
  const names = safety.listBackups(dir).reverse(); // newest first
  if (!names.length) {
    console.log('No backups were found there. If they are on another drive, run:\n  restore-backup.bat --from "E:\\YourBackupFolder"');
    process.exit(1);
  }
  if (await serverIsRunning(port)) {
    console.log('The server is running. Stop it first (close its window, or stop the Windows service), then run this again.');
    process.exit(1);
  }

  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', (line) => (waiting.length ? waiting.shift()(line) : queued.push(line)));
  rl.on('close', () => { inputClosed = true; while (waiting.length) waiting.shift()(''); });
  let chosen = names[0];
  if (!args.includes('--latest')) {
    names.slice(0, 20).forEach((n, i) => {
      const f = path.join(dir, n, 'custom.db');
      const mb = fs.existsSync(f) ? (fs.statSync(f).size / 1048576).toFixed(1) + ' MB' : 'no database!';
      console.log(`  ${String(i + 1).padStart(2)}.  ${when(n)}   ${mb}${i === 0 ? '   (newest)' : ''}`);
    });
    const pick = parseInt(await ask(rl, '\nWhich one? Type its number (or press Enter to cancel): '), 10);
    if (!pick || pick < 1 || pick > Math.min(20, names.length)) { console.log('Cancelled. Nothing was changed.'); rl.close(); return; }
    chosen = names[pick - 1];
  }

  console.log('\nYou are about to replace your CURRENT data with the backup from ' + when(chosen) + '.');
  console.log('Anything entered after that time will be gone from the system.');
  console.log('A safety copy of what is there now is kept in the before-restore folder.');
  const sure = await ask(rl, '\nType RESTORE to continue: ');
  rl.close();
  if (sure.trim() !== 'RESTORE') { console.log('Cancelled. Nothing was changed.'); return; }

  try {
    const r = safety.restoreBackup({ backupPath: path.join(dir, chosen), dbPath: DB_PATH, configPath: CONFIG_PATH, safeDir: path.join(ROOT, 'before-restore') });
    console.log('\nDone. The backup from ' + when(chosen) + ' is back in place.');
    console.log('What was there before is saved in: ' + r.savedTo);
    console.log('Now start the server again (start-server.bat or the Windows service), log in, and check the latest records.');
  } catch (err) {
    console.error('\nNOT restored: ' + (err && err.message ? err.message : err));
    process.exit(1);
  }
})();
