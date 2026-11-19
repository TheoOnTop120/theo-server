'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { transaction } = require('./db');

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function ensureMigrationTable(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      checksum TEXT NOT NULL,
      applied_at TEXT NOT NULL
    )
  `);
}

function runMigrations(database, migrationsDirectory) {
  ensureMigrationTable(database);

  const entries = fs.readdirSync(migrationsDirectory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /^\d+_.+\.sql$/.test(entry.name))
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));

  const expectedNumbers = entries.map((entry) => Number(entry.name.match(/^\d+/)[0]));
  if (new Set(expectedNumbers).size !== expectedNumbers.length
    || expectedNumbers.some((number, index) => number !== index + 1)) {
    throw new Error('Migration sequence must be unique and contiguous from 1.');
  }

  const applied = database.prepare(
    'SELECT name, checksum FROM schema_migrations ORDER BY id'
  ).all();
  if (applied.length > entries.length) throw new Error('Database contains unknown migrations.');
  for (let index = 0; index < applied.length; index += 1) {
    if (applied[index].name !== entries[index].name) {
      throw new Error('Applied migrations are not a contiguous prefix.');
    }
  }

  let appliedCount = 0;
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    const filePath = path.join(migrationsDirectory, entry.name);
    const sql = fs.readFileSync(filePath, 'utf8');
    const checksum = sha256(sql);
    const existing = applied[index];

    if (existing) {
      if (existing.checksum !== checksum) {
        throw new Error(`Migration checksum mismatch: ${entry.name}`);
      }
      continue;
    }

    transaction(database, () => {
      database.exec(sql);
      database.prepare(`
        INSERT INTO schema_migrations (name, checksum, applied_at)
        VALUES (?, ?, ?)
      `).run(entry.name, checksum, new Date().toISOString());
    });
    appliedCount += 1;
  }

  return { appliedCount, migrationCount: entries.length };
}

function migrationStatus(database) {
  ensureMigrationTable(database);
  return database.prepare(`
    SELECT name, checksum, applied_at
    FROM schema_migrations
    ORDER BY id
  `).all();
}

module.exports = { runMigrations, migrationStatus, sha256 };
