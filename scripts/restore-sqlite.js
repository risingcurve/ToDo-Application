#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  ensureParentDir,
  resolveSqlitePath,
  setPrivateFileMode,
  timestamp,
  verifySqliteDatabase,
} = require('./sqlite-utils');

function parseArgs(argv) {
  const force = argv.includes('--force') || process.env.RESTORE_OVERWRITE === 'true';
  const positional = argv.filter((value) => value !== '--force');
  return {
    backupPath: positional[0] || process.env.SQLITE_BACKUP_PATH,
    targetPath: positional[1] ? resolveSqlitePath(positional[1]) : resolveSqlitePath(),
    force,
  };
}

function main() {
  const { backupPath, targetPath, force } = parseArgs(process.argv.slice(2));
  if (!backupPath) {
    throw new Error('Usage: node scripts/restore-sqlite.js <backup.sqlite> [target.sqlite] [--force]');
  }
  if (targetPath === ':memory:') {
    throw new Error('Cannot restore into an in-memory SQLite database.');
  }

  const resolvedBackupPath = path.resolve(backupPath);
  const resolvedTargetPath = path.resolve(targetPath);
  if (resolvedBackupPath === resolvedTargetPath) {
    throw new Error('Backup source and restore target must be different files.');
  }

  verifySqliteDatabase(resolvedBackupPath);
  ensureParentDir(resolvedTargetPath);

  let previousBackupPath = null;
  if (fs.existsSync(resolvedTargetPath)) {
    if (!force) {
      throw new Error(
        `Restore target already exists: ${resolvedTargetPath}. Re-run with --force or RESTORE_OVERWRITE=true.`
      );
    }

    previousBackupPath = `${resolvedTargetPath}.pre-restore-${timestamp()}.bak`;
    fs.copyFileSync(resolvedTargetPath, previousBackupPath);
    setPrivateFileMode(previousBackupPath);
  }

  fs.copyFileSync(resolvedBackupPath, resolvedTargetPath);
  setPrivateFileMode(resolvedTargetPath);

  const result = verifySqliteDatabase(resolvedTargetPath);
  console.log(`SQLite database restored: ${resolvedTargetPath}`);
  if (previousBackupPath) {
    console.log(`Previous database saved: ${previousBackupPath}`);
  }
  console.log(`Integrity: ${result.integrity}`);
  console.log(`Rows: users=${result.counts.users}, tasks=${result.counts.tasks}, sessions=${result.counts.sessions}`);
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
