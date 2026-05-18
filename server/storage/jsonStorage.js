const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const RESOURCE_FILES = Object.freeze({
  tasks: 'tasks.json',
  users: 'users.json',
  sessions: 'sessions.json'
});

function createJsonStorage(options) {
  const dataDir = options.dataDir;
  const errorMessages = options.errorMessages;
  const tempWriteAttempts = options.tempWriteAttempts;
  const paths = {
    tasks: path.join(dataDir, RESOURCE_FILES.tasks),
    users: path.join(dataDir, RESOURCE_FILES.users),
    sessions: path.join(dataDir, RESOURCE_FILES.sessions)
  };

  function ensureDataDir() {
    if (fs.existsSync(dataDir)) {
      const stats = fs.statSync(dataDir);
      if (!stats.isDirectory()) {
        throw new Error(`${dataDir} is not a directory.`);
      }
      if (process.platform !== 'win32') {
        fs.chmodSync(dataDir, 0o700);
      }
      return;
    }
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  }

  function readJsonFile(filePath, fallback, readOptions = {}) {
    const logErrors = readOptions.logErrors ?? true;
    const resourceLabel = getStorageResourceLabel(filePath);
    try {
      if (!fs.existsSync(filePath)) return fallback;
      const data = fs.readFileSync(filePath, 'utf8');
      return JSON.parse(data);
    } catch (err) {
      if (logErrors) console.error(`Unable to read ${resourceLabel} data:`, err.message);
      throw createStorageUnavailableError(filePath);
    }
  }

  function writeJsonFile(filePath, value) {
    const resourceLabel = getStorageResourceLabel(filePath);
    let tempPath = null;
    let tempPathCreated = false;
    try {
      ensureDataDir();
      let lastTempError = null;
      for (let attempt = 0; attempt < tempWriteAttempts; attempt += 1) {
        const tempSuffix = crypto.randomBytes(6).toString('hex');
        tempPath = `${filePath}.${process.pid}.${Date.now()}.${tempSuffix}.tmp`;
        try {
          fs.writeFileSync(tempPath, JSON.stringify(value, null, 2), { mode: 0o600, flag: 'wx' });
          tempPathCreated = true;
          lastTempError = null;
          break;
        } catch (err) {
          if (err?.code !== 'EEXIST') {
            tempPathCreated = true;
            throw err;
          }
          lastTempError = err;
          tempPath = null;
        }
      }
      if (!tempPathCreated) throw lastTempError || new Error('Unable to create a unique temporary data file.');
      fs.renameSync(tempPath, filePath);
      return true;
    } catch (err) {
      cleanupTempJsonFile(tempPathCreated ? tempPath : null, resourceLabel);
      console.error(`Unable to write ${resourceLabel} data:`, err.message);
      return false;
    }
  }

  function cleanupTempJsonFile(tempPath, resourceLabel) {
    if (!tempPath) return;
    try {
      if (fs.existsSync(tempPath)) fs.rmSync(tempPath, { force: true });
    } catch (err) {
      console.error(`Unable to remove temporary ${resourceLabel} data file:`, err.message);
    }
  }

  function readResource(resource, fallback, isValid) {
    const filePath = getResourcePath(resource);
    try {
      const value = readJsonFile(filePath, fallback, { logErrors: false });
      if (isValid(value)) return value;
      if (!writeResource(resource, fallback)) throw createStorageUnavailableError(filePath);
      return fallback;
    } catch (err) {
      if (writeResource(resource, fallback)) return fallback;
      throw err;
    }
  }

  function writeResource(resource, value) {
    return writeJsonFile(getResourcePath(resource), value);
  }

  function getResourcePath(resource) {
    const filePath = paths[resource];
    if (!filePath) throw new Error(`Unknown storage resource: ${resource}`);
    return filePath;
  }

  function createStorageUnavailableError(filePathOrResource) {
    const resourceLabel = getStorageResourceLabel(filePathOrResource);
    const dataError = new Error(`Unable to read ${resourceLabel} data.`);
    dataError.status = 500;
    dataError.exposeMessage = errorMessages.STORAGE_UNAVAILABLE;
    return dataError;
  }

  function getStorageResourceLabel(filePathOrResource) {
    if (filePathOrResource === 'tasks' || filePathOrResource === paths.tasks) return 'tasks';
    if (filePathOrResource === 'users' || filePathOrResource === paths.users) return 'users';
    if (filePathOrResource === 'sessions' || filePathOrResource === paths.sessions) return 'sessions';
    const fileName = path.basename(String(filePathOrResource || 'data'));
    return fileName.replace(/\.json$/, 'data');
  }

  function getWriteFailureMessage(resource) {
    const resourceLabel = getStorageResourceLabel(resource);
    if (resourceLabel === 'users') return errorMessages.FAILED_TO_WRITE_USERS_FILE;
    if (resourceLabel === 'tasks') return errorMessages.FAILED_TO_WRITE_TASKS_FILE;
    if (resourceLabel === 'sessions') return errorMessages.FAILED_TO_WRITE_SESSIONS_FILE;
    return errorMessages.FAILED_TO_WRITE_DATA;
  }

  return {
    driver: 'json',
    paths,
    readTasks: () => readResource('tasks', [], Array.isArray),
    writeTasks: (tasks) => writeResource('tasks', tasks),
    readUsers: () => readResource('users', [], Array.isArray),
    writeUsers: (users) => writeResource('users', users),
    readSessions: () => readResource('sessions', {}, (sessions) => (
      sessions && typeof sessions === 'object' && !Array.isArray(sessions)
    )),
    writeSessions: (sessions) => writeResource('sessions', sessions),
    createStorageUnavailableError,
    getWriteFailureMessage
  };
}

module.exports = {
  createJsonStorage
};
