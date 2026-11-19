'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { openDatabase } = require('../src/db');

const databasePath = process.env.SQLITE_PATH || path.join(__dirname, '..', 'data', 'theo-server.sqlite');
const backupDirectory = process.env.BACKUP_DIR || path.join(__dirname, '..', 'backups');

if (!fs.existsSync(databasePath)) {
  console.error('Base SQLite introuvable.');
  process.exit(1);
}

fs.mkdirSync(backupDirectory, { recursive: true, mode: 0o700 });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const backupPath = path.join(backupDirectory, `theo-server-${stamp}.sqlite`);

const database = openDatabase(databasePath);
try {
  database.exec('PRAGMA wal_checkpoint(PASSIVE)');
  const escaped = backupPath.replace(/'/g, "''");
  database.exec(`VACUUM INTO '${escaped}'`);
  fs.chmodSync(backupPath, 0o600);
  console.log(`Sauvegarde créée : ${backupPath}`);
} finally {
  database.close();
}
