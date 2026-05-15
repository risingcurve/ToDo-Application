#!/usr/bin/env node
'use strict';

const path = require('node:path');
const Database = require('better-sqlite3');
const {
  assertFileExists,
  ensureParentDir,
  resolveDefaultBackupPath,
  resolveSqlitePath,
  setPrivateFileMode,
  verifySqliteDatabase,
} = require('./sqlite-utils');

async function main() {
  const sourcePath = resolveSqlitePath();
  const destinationPath = path.resolve(process.argv[2] || resolveDefaultBackupPath());

  if (sourcePath === ':memory:') {
    throw new Error('Cannot back up an in-memory SQLite database.');
  }
  if (path.resolve(sourcePath) === destinationPath) {
    throw new Error('Backup destination must be different from SQLITE_PATH.');
  }

  assertFileExists(sourcePath, 'SQLite database');
  verifySqliteDatabase(sourcePath);
  ensureParentDir(destinationPath);

  const db = new Database(sourcePath, { readonly: true, fileMustExist: true });
  try {
    await db.backup(destinationPath);
  } finally {
    db.close();
  }

  setPrivateFileMode(destinationPath);
  const result = verifySqliteDatabase(destinationPath);
  console.log(`SQLite backup created: ${destinationPath}`);
  console.log(`Integrity: ${result.integrity}`);
  console.log(`Rows: users=${result.counts.users}, tasks=${result.counts.tasks}, sessions=${result.counts.sessions}`);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
