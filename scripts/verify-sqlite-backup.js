#!/usr/bin/env node
'use strict';

const path = require('node:path');
const { verifySqliteDatabase } = require('./sqlite-utils');

function main() {
  const backupPath = process.argv[2] || process.env.SQLITE_BACKUP_PATH;
  if (!backupPath) {
    throw new Error('Usage: node scripts/verify-sqlite-backup.js <backup.sqlite>');
  }

  const resolvedPath = path.resolve(backupPath);
  const result = verifySqliteDatabase(resolvedPath);
  console.log(`SQLite backup verified: ${resolvedPath}`);
  console.log(`Integrity: ${result.integrity}`);
  console.log(`Rows: users=${result.counts.users}, tasks=${result.counts.tasks}, sessions=${result.counts.sessions}`);
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
