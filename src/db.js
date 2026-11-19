'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

function openDatabase(databasePath) {
  const resolvedPath = path.resolve(databasePath);
  const directory = path.dirname(resolvedPath);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.chmodSync(directory, 0o700);
  const descriptor = fs.openSync(resolvedPath, 'a', 0o600);
  try { fs.fchmodSync(descriptor, 0o600); } finally { fs.closeSync(descriptor); }

  const database = new DatabaseSync(resolvedPath);
  try {
    database.exec('PRAGMA foreign_keys = ON');
    database.exec('PRAGMA journal_mode = WAL');
    database.exec('PRAGMA busy_timeout = 5000');
    database.exec('PRAGMA synchronous = NORMAL');
    fs.chmodSync(resolvedPath, 0o600);
  } catch (error) {
    database.close();
    throw error;
  }

  return database;
}

function transaction(database, work) {
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    database.exec('COMMIT');
    return result;
  } catch (error) {
    try { database.exec('ROLLBACK'); } catch {}
    throw error;
  }
}

module.exports = { openDatabase, transaction }; 
