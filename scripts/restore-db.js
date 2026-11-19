'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { openDatabase, transaction } = require('../src/db');
const {
  activeRuntimeInstances,
  setMaintenanceLock,
} = require('../src/repositories');

const databasePath = process.env.SQLITE_PATH || path.join(__dirname, '..', 'data', 'theo-server.sqlite');
const backupDirectory = process.env.BACKUP_DIR || path.join(__dirname, '..', 'backups');
const backupPath = process.argv[2];
let maintenanceSet = false;
let replacementStarted = false;
let database;
let safetyPath;
let previousPath;
let temporaryPath;
let maintenanceRefresh;

if (!backupPath) {
  console.error('Usage : node scripts/restore-db.js /chemin/sauvegarde.sqlite --force');
  process.exit(1);
}
if (!process.argv.includes('--force')) {
  console.error('Ajoute --force après la sauvegarde pour confirmer la restauration.');
  process.exit(1);
}
if (!fs.existsSync(backupPath)) {
  console.error('Sauvegarde introuvable.');
  process.exit(1);
}
if (!fs.existsSync(databasePath)) {
  console.error('Base courante absente; restauration refusée pour préserver l’état attendu.');
  process.exit(1);
}
if (path.resolve(backupPath) === path.resolve(databasePath)) {
  console.error('La source ne peut pas être la base active.');
  process.exit(1);
}

function validateDatabase(filePath) {
  const candidate = new DatabaseSync(filePath, { readOnly: true });
  try {
    const check = candidate.prepare('PRAGMA integrity_check').all();
    if (check.length !== 1 || check[0].integrity_check !== 'ok') throw new Error('Integrity check failed.');
    if (candidate.prepare('PRAGMA foreign_key_check').all().length) throw new Error('Foreign key check failed.');
    candidate.prepare('SELECT name, checksum FROM schema_migrations ORDER BY id').all();
  } finally {
    candidate.close();
  }
}

function prepareRestoredDatabase(filePath) {
  const candidate = new DatabaseSync(filePath);
  try {
    candidate.exec('PRAGMA foreign_keys = ON');
    candidate.prepare('DELETE FROM runtime_instances').run();
    candidate.prepare(`
      UPDATE settings SET value = '0', type = 'integer', updated_at = ?
      WHERE key = 'maintenance_lock'
    `).run(new Date().toISOString());
  } finally {
    candidate.close();
  }
  fs.chmodSync(filePath, 0o600);
  validateDatabase(filePath);
}

function clearMaintenanceLock() {
  if (!maintenanceSet || replacementStarted) return;
  let owned = false;
  try {
    const current = database || openDatabase(databasePath);
    owned = !database;
    setMaintenanceLock(current, false);
    if (owned) current.close();
    maintenanceSet = false;
  } catch {}
}

function renameIfPresent(from, to) {
  if (fs.existsSync(from)) fs.renameSync(from, to);
}

try {
  validateDatabase(backupPath);
  fs.mkdirSync(backupDirectory, { recursive: true, mode: 0o700 });

  database = openDatabase(databasePath);
  transaction(database, () => {
    if (activeRuntimeInstances(database).length) {
      throw new Error('Une instance Theo Server utilise encore la base; arrêt complet obligatoire.');
    }
    setMaintenanceLock(database, true);
  });
  maintenanceSet = true;
  maintenanceRefresh = setInterval(() => {
    try { setMaintenanceLock(database, true); }
    catch (error) { console.error(`Verrou de maintenance impossible à prolonger : ${error.message}`); }
  }, 30_000);
  maintenanceRefresh.unref();

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  safetyPath = path.join(backupDirectory, `theo-server-pre-restore-${stamp}.sqlite`);
  database.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  database.exec(`VACUUM INTO '${safetyPath.replace(/'/g, "''")}'`);
  fs.chmodSync(safetyPath, 0o600);

  const directory = path.dirname(databasePath);
  temporaryPath = path.join(directory, `.theo-restore-${process.pid}.sqlite`);
  previousPath = path.join(directory, `.theo-before-restore-${process.pid}.sqlite`);
  fs.copyFileSync(backupPath, temporaryPath, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(temporaryPath, 0o600);
  prepareRestoredDatabase(temporaryPath);

  clearInterval(maintenanceRefresh);
  maintenanceRefresh = null;
  database.close();
  database = null;

  const oldWal = `${databasePath}-wal`;
  const oldShm = `${databasePath}-shm`;
  replacementStarted = true;
  renameIfPresent(databasePath, previousPath);
  renameIfPresent(oldWal, `${previousPath}-wal`);
  renameIfPresent(oldShm, `${previousPath}-shm`);
  fs.renameSync(temporaryPath, databasePath);

  const restored = openDatabase(databasePath);
  try { setMaintenanceLock(restored, false); } finally { restored.close(); }
  fs.chmodSync(databasePath, 0o600);
  console.log(`Sauvegarde restaurée; snapshot de sécurité conservé : ${safetyPath}`);
} catch (error) {
  if (replacementStarted && previousPath && fs.existsSync(previousPath)) {
    const failedPath = `${databasePath}.failed-${process.pid}`;
    renameIfPresent(databasePath, failedPath);
    renameIfPresent(`${databasePath}-wal`, `${failedPath}-wal`);
    renameIfPresent(`${databasePath}-shm`, `${failedPath}-shm`);
    fs.renameSync(previousPath, databasePath);
    renameIfPresent(`${previousPath}-wal`, `${databasePath}-wal`);
    renameIfPresent(`${previousPath}-shm`, `${databasePath}-shm`);
    replacementStarted = false;
    clearMaintenanceLock();
  } else {
    clearMaintenanceLock();
  }
  if (temporaryPath && fs.existsSync(temporaryPath)) fs.rmSync(temporaryPath, { force: true });
  console.error(`Restauration refusée ou annulée : ${error.message}`);
  process.exitCode = 1;
} finally {
  if (maintenanceRefresh) clearInterval(maintenanceRefresh);
  if (database) database.close();
}
