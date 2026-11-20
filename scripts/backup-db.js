'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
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
} finally {
  database.close();
}

// Vérification d'intégrité du backup créé.
function verifyBackup(filePath) {
  const candidate = new DatabaseSync(filePath, { readOnly: true });
  try {
    const integrity = candidate.prepare('PRAGMA integrity_check').all();
    if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok') {
      throw new Error(`integrity_check: ${integrity.map((row) => row.integrity_check).join(', ')}`);
    }
    const foreignKeys = candidate.prepare('PRAGMA foreign_key_check').all();
    if (foreignKeys.length) throw new Error('foreign_key_check failed');
    const size = fs.statSync(filePath).size;
    if (size < 1024) throw new Error('backup too small');
    return { integrity: 'ok', size };
  } finally {
    candidate.close();
  }
}

let verification;
try {
  verification = verifyBackup(backupPath);
} catch (error) {
  try { fs.rmSync(backupPath, { force: true }); } catch {}
  console.error(`Sauvegarde invalide, fichier supprimé : ${error.message}`);
  process.exit(1);
}

// Rotation prudente : conserve au moins 7 sauvegardes et supprime celles de plus de 30 jours.
try {
  const retentionDays = Number(process.env.BACKUP_RETENTION_DAYS || 30);
  const minKeep = Number(process.env.BACKUP_RETENTION_MIN_KEEP || 7);
  const cutoff = Date.now() - retentionDays * 86400000;
  const files = fs.readdirSync(backupDirectory)
    .filter((name) => /^theo-server-.*\.sqlite$/.test(name))
    .map((name) => {
      const fullPath = path.join(backupDirectory, name);
      return { name, fullPath, mtime: fs.statSync(fullPath).mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
  if (files.length > minKeep) {
    for (const file of files.slice(minKeep)) {
      if (file.mtime < cutoff) {
        fs.rmSync(file.fullPath, { force: true });
        console.log(`Ancienne sauvegarde supprimée : ${file.name}`);
      }
    }
  }
} catch (error) {
  console.error(`[backup] rotation impossible : ${error.message}`);
}

console.log(`Sauvegarde créée et vérifiée : ${backupPath} (${verification.size} octets)`);
