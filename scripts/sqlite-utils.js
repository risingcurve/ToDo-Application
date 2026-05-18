'use strict';

const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');

const REQUIRED_TABLES = ['users', 'tasks', 'sessions'];

function timestamp() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/[:]/g, '');
}

function resolveSqlitePath(explicitPath) {
  const configuredPath = explicitPath || process.env.SQLITE_PATH;
  if (configuredPath) {
    return configuredPath === ':memory:' ? configuredPath : path.resolve(configuredPath);
  }

  return path.resolve(process.env.DATA_DIR || './data', 'risingcurve.sqlite');
}

function resolveDefaultBackupPath() {
  return path.resolve(
    process.env.BACKUP_DIR || './backups',
    `risingcurve-${timestamp()}.sqlite`
  );
}

function ensureParentDir(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
}

function setPrivateFileMode(filePath) {
  if (process.platform === 'win32') {
    return;
  }
  fs.chmodSync(filePath, 0o600);
}

function assertFileExists(filePath, label) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`${label} does not exist: ${filePath}`);
  }
}

function verifySqliteDatabase(filePath) {
  assertFileExists(filePath, 'SQLite database');

  const db = new Database(filePath, { readonly: true, fileMustExist: true });
  try {
    const integrity = db.pragma('integrity_check', { simple: true });
    if (integrity !== 'ok') {
      throw new Error(`SQLite integrity check failed: ${integrity}`);
    }

    const tableRows = db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
    ).all();
    const tables = new Set(tableRows.map((row) => row.name));
    const missingTables = REQUIRED_TABLES.filter((table) => !tables.has(table));
    if (missingTables.length > 0) {
      throw new Error(`SQLite database is missing required tables: ${missingTables.join(', ')}`);
    }

    const counts = Object.fromEntries(
      REQUIRED_TABLES.map((table) => [
        table,
        db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get().count,
      ])
    );

    return {
      integrity,
      counts,
      tables: [...tables].sort(),
    };
  } finally {
    db.close();
  }
}

module.exports = {
  REQUIRED_TABLES,
  assertFileExists,
  ensureParentDir,
  resolveDefaultBackupPath,
  resolveSqlitePath,
  setPrivateFileMode,
  timestamp,
  verifySqliteDatabase,
};
