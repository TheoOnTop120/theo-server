'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const { openDatabase } = require('../src/db');
const { runMigrations } = require('../src/migrations');

test('VACUUM INTO creates a coherent readable backup', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'theo-backup-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  const databasePath = path.join(directory, 'theo.sqlite');
  const backupPath = path.join(directory, 'backup.sqlite');
  const database = openDatabase(databasePath);
  runMigrations(database, path.join(__dirname, '..', 'migrations'));

  const now = new Date().toISOString();
  database.prepare(`
    INSERT INTO users (
      email, display_name, role, active, email_verified, created_at, updated_at
    ) VALUES (?, ?, 'user', 1, 0, ?, ?)
  `).run('backup@example.com', 'Backup', now, now);

  database.exec('PRAGMA wal_checkpoint(PASSIVE)');
  const escaped = backupPath.replace(/'/g, "''");
  database.exec(`VACUUM INTO '${escaped}'`);
  fs.chmodSync(backupPath, 0o600);

  const backup = new DatabaseSync(backupPath, { readOnly: true });
  const integrity = backup.prepare('PRAGMA integrity_check').all();
  assert.equal(integrity[0].integrity_check, 'ok');
  assert.equal(backup.prepare("SELECT count(*) AS n FROM users WHERE email = 'backup@example.com'").get().n, 1);

  assert.equal((fs.statSync(backupPath).mode & 0o777).toString(8), '600');
  backup.close();
  database.close();
});

test('a backup can be validated and copied as a restoration candidate', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'theo-restore-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));

  const sourcePath = path.join(directory, 'source.sqlite');
  const restoredPath = path.join(directory, 'restored.sqlite');
  const database = openDatabase(sourcePath);
  runMigrations(database, path.join(__dirname, '..', 'migrations'));
  const now = new Date().toISOString();
  database.prepare(`
    INSERT INTO settings (key, value, type, updated_at)
    VALUES ('site_name', 'Theo Server', 'string', ?)
  `).run(now);
  database.close();

  fs.copyFileSync(sourcePath, restoredPath);
  fs.chmodSync(restoredPath, 0o600);

  const restored = new DatabaseSync(restoredPath, { readOnly: true });
  assert.equal(restored.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.equal(restored.prepare("SELECT value FROM settings WHERE key = 'site_name'").get().value, 'Theo Server');
  assert.equal((fs.statSync(restoredPath).mode & 0o777).toString(8), '600');
  restored.close();
});
