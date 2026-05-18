'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const Database = require('better-sqlite3');
const { createSqliteStorage } = require('../server/storage/sqliteStorage');

const repoRoot = path.join(__dirname, '..');

test('sqlite maintenance scripts back up, verify, and restore the app database', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-sqlite-maintenance-'));
  const sourcePath = path.join(tempDir, 'source.sqlite');
  const backupDir = path.join(tempDir, 'backups');
  const restorePath = path.join(tempDir, 'restored.sqlite');

  const storage = createSqliteStorage({
    sqlitePath: sourcePath,
    errorMessages: { usersCorrupted: 'users table is corrupted.' },
  });
  await storage.writeUsers([
    {
      id: '1',
      name: 'Ops User',
      email: 'ops@example.com',
      password: 'hash',
    },
  ]);
  await storage.writeTasks([
    {
      id: '1',
      userId: '1',
      title: 'Back up database',
      description: '',
      completed: false,
      priority: 'high',
      dueDate: '2026-05-14',
      createdAt: '2026-05-14T00:00:00.000Z',
    },
  ]);
  await storage.writeSessions({
    token1: {
      userId: '1',
      createdAt: '2026-05-14T00:00:00.000Z',
      expiresAt: '2026-05-15T00:00:00.000Z',
    },
  });

  execFileSync(process.execPath, ['scripts/backup-sqlite.js'], {
    cwd: repoRoot,
    env: {
      ...process.env,
      SQLITE_PATH: sourcePath,
      BACKUP_DIR: backupDir,
    },
    stdio: 'pipe',
  });

  const backups = fs.readdirSync(backupDir).filter((fileName) => fileName.endsWith('.sqlite'));
  assert.equal(backups.length, 1);

  const backupPath = path.join(backupDir, backups[0]);
  execFileSync(process.execPath, ['scripts/verify-sqlite-backup.js', backupPath], {
    cwd: repoRoot,
    stdio: 'pipe',
  });
  execFileSync(process.execPath, ['scripts/restore-sqlite.js', backupPath, restorePath], {
    cwd: repoRoot,
    stdio: 'pipe',
  });

  const restoredDb = new Database(restorePath, { readonly: true, fileMustExist: true });
  try {
    assert.equal(restoredDb.prepare('SELECT COUNT(*) AS count FROM users').get().count, 1);
    assert.equal(restoredDb.prepare('SELECT COUNT(*) AS count FROM tasks').get().count, 1);
    assert.equal(restoredDb.prepare('SELECT COUNT(*) AS count FROM sessions').get().count, 1);
  } finally {
    restoredDb.close();
  }
});
