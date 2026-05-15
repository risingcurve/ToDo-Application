const fs = require('fs');
const path = require('path');

function createSqliteStorage(options) {
  const Database = require('better-sqlite3');
  const dataDir = options.dataDir;
  const errorMessages = options.errorMessages;
  const databasePath = resolveSqlitePath(options);

  ensureSqliteParent(databasePath, dataDir);
  const db = new Database(databasePath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password TEXT NOT NULL,
      payload TEXT NOT NULL DEFAULT '{}'
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY,
      user_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      completed INTEGER NOT NULL DEFAULT 0,
      priority TEXT NOT NULL DEFAULT 'medium',
      due_date TEXT,
      created_at TEXT,
      updated_at TEXT,
      payload TEXT NOT NULL DEFAULT '{}'
    );

    CREATE INDEX IF NOT EXISTS idx_tasks_user_id ON tasks(user_id);
    CREATE INDEX IF NOT EXISTS idx_tasks_user_priority ON tasks(user_id, priority);

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      created_at TEXT,
      expires_at TEXT NOT NULL,
      payload TEXT NOT NULL DEFAULT '{}'
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

    CREATE TABLE IF NOT EXISTS storage_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    INSERT INTO storage_meta (key, value, updated_at)
    VALUES ('schema_version', '1', datetime('now'))
    ON CONFLICT(key) DO NOTHING;
  `);
  tightenDatabaseFileMode(databasePath);

  const readUsersStatement = db.prepare('SELECT id, name, email, password, payload FROM users ORDER BY id');
  const readTasksStatement = db.prepare(`
    SELECT id, user_id, title, description, completed, priority, due_date, created_at, updated_at, payload
    FROM tasks
    ORDER BY id
  `);
  const readSessionsStatement = db.prepare('SELECT token, user_id, created_at, expires_at, payload FROM sessions');
  const insertUserStatement = db.prepare(`
    INSERT INTO users (id, name, email, password, payload)
    VALUES (@id, @name, @email, @password, @payload)
  `);
  const insertTaskStatement = db.prepare(`
    INSERT INTO tasks (
      id,
      user_id,
      title,
      description,
      completed,
      priority,
      due_date,
      created_at,
      updated_at,
      payload
    ) VALUES (
      @id,
      @userId,
      @title,
      @description,
      @completed,
      @priority,
      @dueDate,
      @createdAt,
      @updatedAt,
      @payload
    )
  `);
  const insertSessionStatement = db.prepare(`
    INSERT INTO sessions (token, user_id, created_at, expires_at, payload)
    VALUES (@token, @userId, @createdAt, @expiresAt, @payload)
  `);
  const replaceUsers = db.transaction((users) => {
    db.prepare('DELETE FROM users').run();
    users.map(normalizeUserForStorage).filter(Boolean).forEach((user) => insertUserStatement.run(user));
  });
  const replaceTasks = db.transaction((tasks) => {
    db.prepare('DELETE FROM tasks').run();
    tasks.map(normalizeTaskForStorage).filter(Boolean).forEach((task) => insertTaskStatement.run(task));
  });
  const replaceSessions = db.transaction((sessions) => {
    db.prepare('DELETE FROM sessions').run();
    Object.entries(sessions)
      .map(([token, session]) => normalizeSessionForStorage(token, session))
      .filter(Boolean)
      .forEach((session) => insertSessionStatement.run(session));
  });

  function readUsers() {
    try {
      return readUsersStatement.all().map(rowToUser);
    } catch (err) {
      throw createStorageUnavailableError('users');
    }
  }

  function readTasks() {
    try {
      return readTasksStatement.all().map(rowToTask);
    } catch (err) {
      throw createStorageUnavailableError('tasks');
    }
  }

  function readSessions() {
    try {
      return readSessionsStatement.all().reduce((sessions, row) => {
        sessions[row.token] = rowToSession(row);
        return sessions;
      }, {});
    } catch (err) {
      throw createStorageUnavailableError('sessions');
    }
  }

  function createStorageUnavailableError(resource) {
    const dataError = new Error(`Unable to read ${resource} data.`);
    dataError.status = 500;
    dataError.exposeMessage = errorMessages.STORAGE_UNAVAILABLE;
    return dataError;
  }

  function getWriteFailureMessage(resource) {
    if (resource === 'users') return errorMessages.FAILED_TO_WRITE_USERS_FILE;
    if (resource === 'tasks') return errorMessages.FAILED_TO_WRITE_TASKS_FILE;
    if (resource === 'sessions') return errorMessages.FAILED_TO_WRITE_SESSIONS_FILE;
    return errorMessages.FAILED_TO_WRITE_DATA;
  }

  return {
    driver: 'sqlite',
    paths: {
      database: databasePath
    },
    readTasks,
    writeTasks: (tasks) => writeTable('tasks', tasks, replaceTasks, Array.isArray),
    readUsers,
    writeUsers: (users) => writeTable('users', users, replaceUsers, Array.isArray),
    readSessions,
    writeSessions: (sessions) => writeTable('sessions', sessions, replaceSessions, (value) => (
      value && typeof value === 'object' && !Array.isArray(value)
    )),
    createStorageUnavailableError,
    getWriteFailureMessage
  };
}

function writeTable(resource, value, replace, isValid) {
  try {
    if (!isValid(value)) throw new Error(`Invalid ${resource} payload.`);
    replace(value);
    return true;
  } catch (err) {
    console.error(`Unable to write ${resource} data:`, err.message);
    return false;
  }
}

function rowToUser(row) {
  const payload = parsePayload(row.payload);
  return {
    ...payload,
    id: row.id,
    name: row.name,
    email: row.email,
    password: row.password
  };
}

function rowToTask(row) {
  const payload = parsePayload(row.payload);
  return {
    ...payload,
    id: row.id,
    userId: row.user_id,
    title: row.title,
    description: row.description,
    completed: row.completed === 1,
    priority: row.priority,
    dueDate: row.due_date,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function rowToSession(row) {
  const payload = parsePayload(row.payload);
  return {
    ...payload,
    userId: row.user_id,
    createdAt: row.created_at,
    expiresAt: row.expires_at
  };
}

function normalizeUserForStorage(user) {
  if (!isRecordObject(user)) return null;
  const id = parsePositiveInteger(user.id);
  if (!id || typeof user.password !== 'string') return null;
  const name = typeof user.name === 'string' && user.name.trim() ? user.name : 'User';
  const email = typeof user.email === 'string' ? user.email.trim().toLowerCase() : '';
  if (!email) return null;
  return {
    id,
    name,
    email,
    password: user.password,
    payload: JSON.stringify(user)
  };
}

function normalizeTaskForStorage(task) {
  if (!isRecordObject(task)) return null;
  const id = parsePositiveInteger(task.id);
  const userId = parsePositiveInteger(task.userId);
  if (!id || !userId) return null;
  return {
    id,
    userId,
    title: typeof task.title === 'string' ? task.title : '',
    description: typeof task.description === 'string' ? task.description : '',
    completed: task.completed === true || String(task.completed).trim().toLowerCase() === 'true' ? 1 : 0,
    priority: typeof task.priority === 'string' && task.priority.trim() ? task.priority.trim().toLowerCase() : 'medium',
    dueDate: typeof task.dueDate === 'string' && task.dueDate.trim() ? task.dueDate.trim() : null,
    createdAt: typeof task.createdAt === 'string' && task.createdAt.trim() ? task.createdAt.trim() : null,
    updatedAt: typeof task.updatedAt === 'string' && task.updatedAt.trim() ? task.updatedAt.trim() : null,
    payload: JSON.stringify(task)
  };
}

function normalizeSessionForStorage(token, session) {
  if (typeof token !== 'string' || !isRecordObject(session)) return null;
  const userId = parsePositiveInteger(session.userId);
  if (!userId || typeof session.expiresAt !== 'string' || !session.expiresAt.trim()) return null;
  return {
    token,
    userId,
    createdAt: typeof session.createdAt === 'string' && session.createdAt.trim() ? session.createdAt.trim() : null,
    expiresAt: session.expiresAt.trim(),
    payload: JSON.stringify(session)
  };
}

function parsePayload(value) {
  try {
    const payload = JSON.parse(value || '{}');
    return isRecordObject(payload) ? payload : {};
  } catch (err) {
    return {};
  }
}

function isRecordObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

function parsePositiveInteger(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? value : null;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function resolveSqlitePath(options) {
  const configuredPath = String(options.sqlitePath || '').trim();
  if (configuredPath === ':memory:') return configuredPath;
  if (configuredPath) return path.resolve(configuredPath);
  return path.join(options.dataDir, 'risingcurve.sqlite');
}

function ensureSqliteParent(databasePath, dataDir) {
  if (databasePath === ':memory:') return;
  const parentDir = path.dirname(databasePath);
  if (fs.existsSync(parentDir)) {
    const stats = fs.statSync(parentDir);
    if (!stats.isDirectory()) {
      throw new Error(`${parentDir} is not a directory.`);
    }
    if (process.platform !== 'win32') fs.chmodSync(parentDir, 0o700);
    return;
  }
  fs.mkdirSync(parentDir || dataDir, { recursive: true, mode: 0o700 });
}

function tightenDatabaseFileMode(databasePath) {
  if (databasePath === ':memory:' || process.platform === 'win32') return;
  try {
    fs.chmodSync(databasePath, 0o600);
  } catch (err) {
    console.error('Unable to tighten SQLite database file permissions:', err.message);
  }
}

module.exports = {
  createSqliteStorage
};
