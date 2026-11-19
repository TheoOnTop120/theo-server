'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { openDatabase } = require('../src/db');
const { runMigrations } = require('../src/migrations');
const repositories = require('../src/repositories');

test('restore refuses active runtime and atomically restores with safety backup', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'theo-restore-test-'));
  const databasePath = path.join(directory, 'theo.sqlite');
  const backupDirectory = path.join(directory, 'backups');
  const backupPath = path.join(directory, 'source.sqlite');
  const restoreScript = path.join(__dirname, '..', 'scripts', 'restore-db.js');
  fs.mkdirSync(backupDirectory, { mode: 0o700 });

  const database = openDatabase(databasePath);
  runMigrations(database, path.join(__dirname, '..', 'migrations'));
  repositories.setSetting(database, 'marker', 'current');
  repositories.setSetting(database, 'marker', 'backup');
  database.exec(`VACUUM INTO '${backupPath.replace(/'/g, "''")}'`);
  repositories.setSetting(database, 'marker', 'current');
  const instanceId = 'test-running-instance';
  repositories.registerRuntimeInstance(database, instanceId);
  database.close();
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  const env = { ...process.env, SQLITE_PATH: databasePath, BACKUP_DIR: backupDirectory };
  const blocked = spawnSync(process.execPath, [restoreScript, backupPath, '--force'], { env, encoding: 'utf8' });
  assert.notEqual(blocked.status, 0);
  const stillCurrent = openDatabase(databasePath);
  assert.equal(repositories.getSetting(stillCurrent, 'marker').value, 'current');
  repositories.releaseRuntimeInstance(stillCurrent, instanceId);
  stillCurrent.close();

  const restored = spawnSync(process.execPath, [restoreScript, backupPath, '--force'], { env, encoding: 'utf8' });
  assert.equal(restored.status, 0, restored.stderr);
  const after = openDatabase(databasePath);
  assert.equal(repositories.getSetting(after, 'marker').value, 'backup');
  assert.equal(repositories.getSetting(after, 'maintenance_lock').value, '0');
  after.close();
  assert.equal(fs.readdirSync(backupDirectory).filter((name) => name.startsWith('theo-server-pre-restore-')).length, 1);
});
