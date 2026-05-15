const express = require("express");
const cors = require("cors");
const path = require("path");
const crypto = require('crypto');
const { createStorage } = require('./server/storage');

const app = express();
const PORT = getPositiveIntegerEnv('PORT', 3000, { max: 65535 });
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const STORAGE_DRIVER = parseStorageDriverEnv(process.env.STORAGE_DRIVER);
const SQLITE_PATH = process.env.SQLITE_PATH;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const TASK_PRIORITIES = ["low", "medium", "high"];
const TASK_FILTERS = ["all", "active", "completed", "overdue", "dueSoon"];
const TASK_SORTS = ["createdAt", "updatedAt", "title", "dueDate", "priority"];
const ERROR_MESSAGES = Object.freeze({
  UNAUTHORIZED: 'Unauthorized',
  INVALID_JSON_BODY: 'Invalid JSON body.',
  REQUEST_BODY_TOO_LARGE: 'Request body is too large.',
  RECORD_NOT_FOUND: 'Record not found.',
  NOT_FOUND: 'Not found.',
  TOO_MANY_ATTEMPTS: 'Too many attempts. Try again later.',
  INVALID_CREDENTIALS: 'Invalid credentials.',
  FAILED_TO_WRITE_DATA: 'Failed to write data file.',
  FAILED_TO_WRITE_USERS_FILE: 'Failed to write users file.',
  FAILED_TO_WRITE_TASKS_FILE: 'Failed to write tasks file.',
  FAILED_TO_WRITE_SESSIONS_FILE: 'Failed to write sessions file.',
  FAILED_TO_CREATE_SESSION: 'Failed to create session.',
  FAILED_TO_SEED_DEMO_TASKS: 'Failed to seed demo tasks.',
  FAILED_TO_CREATE_DEFAULT_TASKS: 'Failed to create default tasks.',
  FAILED_TO_ALLOCATE_ID: 'Unable to allocate a new record id.',
  STORAGE_UNAVAILABLE: 'Stored data is unavailable. Check the local JSON files.'
});
const TITLE_MAX_LENGTH = 120;
const DESCRIPTION_MAX_LENGTH = 1200;
const SEARCH_MAX_LENGTH = 120;
const QUERY_PARAM_MAX_LENGTH = 100;
const NAME_MAX_LENGTH = 80;
const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_MAX_LENGTH = 512;
const EMAIL_MAX_LENGTH = 254;
const MAX_DATE_TIME_MS = 8_640_000_000_000_000;
const MAX_TIMER_INTERVAL_MS = 2_147_483_647;
const EMAIL_PATTERN = /^[^\s@\u0000-\u001F\u007F]+@[^\s@\u0000-\u001F\u007F]+\.[^\s@\u0000-\u001F\u007F]+$/;
const ISO_DATE_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/;
const SESSION_TTL_MS = getPositiveIntegerEnv('SESSION_TTL_MS', 24 * 60 * 60 * 1000, {
  max: MAX_DATE_TIME_MS - Date.now()
});
const PASSWORD_ITERATIONS = 210000;
const PASSWORD_MIN_ITERATIONS = 100000;
const PASSWORD_MAX_ITERATIONS = 600000;
const PASSWORD_KEYLEN = 32;
const PASSWORD_DIGEST = 'sha256';
const PASSWORD_SALT_HEX_LENGTH = 32;
const PASSWORD_HASH_HEX_LENGTH = PASSWORD_KEYLEN * 2;
const SESSION_TOKEN_LENGTH = 64;
const SESSION_TOKEN_PATTERN = new RegExp(`^[a-f0-9]{${SESSION_TOKEN_LENGTH}}$`, 'i');
const MAX_SESSIONS_PER_USER = 10;
const TEMP_WRITE_ATTEMPTS = 5;
const TOKEN_GENERATION_ATTEMPTS = 10;
const AUTH_RATE_LIMIT_WINDOW_MS = getPositiveIntegerEnv('AUTH_RATE_LIMIT_WINDOW_MS', 15 * 60 * 1000, {
  max: MAX_TIMER_INTERVAL_MS
});
const AUTH_RATE_LIMIT_MAX = getPositiveIntegerEnv('AUTH_RATE_LIMIT_MAX', 30);
const SESSION_CLEANUP_INTERVAL_MS = getPositiveIntegerEnv('SESSION_CLEANUP_INTERVAL_MS', 60 * 60 * 1000, {
  max: MAX_TIMER_INTERVAL_MS
});
const TRUST_PROXY = parseTrustProxyEnv(process.env.TRUST_PROXY);
const ALLOWED_ORIGINS = parseAllowedOrigins(process.env.ALLOWED_ORIGINS);
const ENABLE_DEMO = parseBooleanEnv(process.env.ENABLE_DEMO);
const DEMO_ENABLED = ENABLE_DEMO === true || (ENABLE_DEMO === undefined && !IS_PRODUCTION);
const rateLimitBuckets = new Map();
const storage = createStorage({
  driver: STORAGE_DRIVER,
  dataDir: DATA_DIR,
  sqlitePath: SQLITE_PATH,
  errorMessages: ERROR_MESSAGES,
  tempWriteAttempts: TEMP_WRITE_ATTEMPTS
});

app.set('port', PORT);
app.set('storage driver', STORAGE_DRIVER);
if (TRUST_PROXY !== false) {
  app.set('trust proxy', TRUST_PROXY);
}
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('Vary', 'Origin');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'self'; form-action 'self'; object-src 'none'; frame-ancestors 'none';"
  );
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  if (IS_PRODUCTION) {
    res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
  }
  next();
});
app.use(cors({
  credentials: false,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  maxAge: 300,
  optionsSuccessStatus: 204,
  origin(origin, callback) {
    if (!IS_PRODUCTION || !origin) {
      return callback(null, true);
    }
    const normalizedOrigin = normalizeRequestOrigin(origin);
    if (normalizedOrigin && ALLOWED_ORIGINS.includes(normalizedOrigin)) {
      return callback(null, normalizedOrigin);
    }
    return callback(null, false);
  }
}));
app.use((req, res, next) => {
  if (
    req.path === '/tasks' ||
    req.path === '/tasks/stats' ||
    req.path.startsWith('/tasks/') ||
    req.path === '/signup' ||
    req.path === '/login' ||
    req.path === '/logout' ||
    req.path === '/demo-login'
  ) {
    res.setHeader('Cache-Control', 'no-store');
  }
  next();
});
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json({ limit: '32kb' }));
app.use((err, req, res, next) => {
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ error: ERROR_MESSAGES.REQUEST_BODY_TOO_LARGE });
  }
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({ error: ERROR_MESSAGES.INVALID_JSON_BODY });
  }
  return next(err);
});

function getPositiveIntegerEnv(name, fallback, options = {}) {
  const rawValue = process.env[name];
  if (rawValue === undefined || !/^\d+$/.test(String(rawValue).trim())) return fallback;
  const value = Number(String(rawValue).trim());
  const max = options.max ?? Number.MAX_SAFE_INTEGER;
  return Number.isSafeInteger(value) && value > 0 && value <= max ? value : fallback;
}

function parseTrustProxyEnv(value) {
  const normalized = String(value || '').trim();
  const lowered = normalized.toLowerCase();
  if (!lowered || ['false', '0', 'no'].includes(lowered)) return false;
  if (['true', 'yes'].includes(lowered)) return true;
  if (/^\d+$/.test(normalized)) {
    const hopCount = Number(normalized);
    return Number.isSafeInteger(hopCount) && hopCount > 0 ? hopCount : false;
  }
  if (/^[+-]?(?:\d+\.?\d*|\d*\.\d+)(?:e[+-]?\d+)?$/i.test(normalized)) return false;
  return normalized;
}

function parseBooleanEnv(value) {
  if (value === undefined) return undefined;
  const normalized = String(value).trim().toLowerCase();
  if (!normalized) return undefined;
  if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
  if (['false', '0', 'no', 'off'].includes(normalized)) return false;
  return null;
}

function parseStorageDriverEnv(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (normalized === 'sqlite') return 'sqlite';
  return 'json';
}

function parseAllowedOrigins(value) {
  return String(value || '')
    .split(',')
    .map(normalizeAllowedOrigin)
    .filter(Boolean);
}

function normalizeAllowedOrigin(value) {
  const trimmed = String(value || '').trim();
  if (!trimmed) return null;
  try {
    const origin = new URL(trimmed);
    return ['http:', 'https:'].includes(origin.protocol) ? origin.origin : null;
  } catch (err) {
    return null;
  }
}

function normalizeRequestOrigin(value) {
  const trimmed = String(value || '').trim();
  if (!trimmed) return null;
  try {
    const origin = new URL(trimmed);
    if (!['http:', 'https:'].includes(origin.protocol)) return null;
    if (origin.pathname !== '/' || origin.search || origin.hash) return null;
    return origin.origin;
  } catch (err) {
    return null;
  }
}

function readTasks() {
  return storage.readTasks();
}

function writeTasks(tasks, res = null) {
  return writeStorageResource('tasks', tasks, res);
}

function readUsers() {
  return storage.readUsers();
}
function writeUsers(users) {
  return writeStorageResource('users', users);
}
function readSessions() {
  return storage.readSessions();
}
function writeSessions(sessions) {
  return writeStorageResource('sessions', sessions);
}
function writeSessionsOrThrow(sessions) {
  if (!writeSessions(sessions)) throw storage.createStorageUnavailableError('sessions');
}
function writeStorageResource(resource, value, res = null) {
  const writeMethod = `write${resource.charAt(0).toUpperCase()}${resource.slice(1)}`;
  const ok = storage[writeMethod](value);
  if (!ok && res) res.status(500).json({ error: storage.getWriteFailureMessage(resource) });
  return ok;
}
function readSessionsSafe() {
  try {
    return readSessions();
  } catch (err) {
    if (writeSessions({})) return {};
    throw err;
  }
}

function cleanupExpiredSessionsPeriodic() {
  try {
    const sessions = readSessionsSafe();
    if (cleanupExpiredSessions(sessions)) {
      writeSessionsOrThrow(sessions);
    }
  } catch (err) {
    console.error('Unable to clean up expired sessions:', err.message);
  }
}
setInterval(cleanupExpiredSessionsPeriodic, Math.max(5 * 60 * 1000, SESSION_CLEANUP_INTERVAL_MS)).unref();

function cleanupExpiredRateLimitBuckets() {
  const now = Date.now();
  for (const [key, bucket] of rateLimitBuckets) {
    if (!bucket || !bucket.resetAt || bucket.resetAt <= now) {
      rateLimitBuckets.delete(key);
    }
  }
}
setInterval(cleanupExpiredRateLimitBuckets, Math.max(5 * 60 * 1000, AUTH_RATE_LIMIT_WINDOW_MS)).unref();

function getSessionUserId(session) {
  if (!session || typeof session !== 'object') return null;
  const userId = parseStoredPositiveInteger(session.userId);
  if (!userId) return null;
  if (!session.expiresAt) return null;
  const expiresAt = getIsoDateTimeMs(session.expiresAt);
  if (expiresAt === null || expiresAt <= Date.now()) return null;
  return userId;
}

function cleanupExpiredSessions(sessions, validUserIds = null) {
  let didChange = false;
  Object.entries(sessions).forEach(([token, session]) => {
    if (
      !SESSION_TOKEN_PATTERN.test(token) ||
      !session ||
      typeof session !== 'object' ||
      !session.expiresAt ||
      getIsoDateTimeMs(session.expiresAt) === null
    ) {
      delete sessions[token];
      didChange = true;
      return;
    }
    if (validUserIds) {
      const userId = parseStoredPositiveInteger(session.userId);
      if (!userId || !validUserIds.has(userId)) {
        delete sessions[token];
        didChange = true;
        return;
      }
    }
    if (getIsoDateTimeMs(session.expiresAt) <= Date.now()) {
      delete sessions[token];
      didChange = true;
    }
  });
  return didChange;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(
    String(password),
    salt,
    PASSWORD_ITERATIONS,
    PASSWORD_KEYLEN,
    PASSWORD_DIGEST
  ).toString('hex');
  return `pbkdf2$${PASSWORD_ITERATIONS}$${salt}$${hash}`;
}
function hashPasswordLegacy(password) {
  return crypto.createHash('sha256').update(String(password)).digest('hex');
}
function timingSafeEqualHex(left, right) {
  if (!/^[a-f0-9]+$/i.test(left) || !/^[a-f0-9]+$/i.test(right)) return false;
  if (left.length % 2 !== 0 || right.length % 2 !== 0) return false;
  const leftBuffer = Buffer.from(left, 'hex');
  const rightBuffer = Buffer.from(right, 'hex');
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}
function verifyPassword(password, storedHash) {
  if (typeof storedHash !== 'string') return false;
  if (/^[a-f0-9]{64}$/i.test(storedHash)) {
    return timingSafeEqualHex(hashPasswordLegacy(password), storedHash);
  }

  const parts = storedHash.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  if (!/^\d+$/.test(parts[1])) return false;
  const iterations = Number(parts[1]);
  const salt = parts[2];
  const hash = parts[3];
  if (
    !Number.isInteger(iterations) ||
    iterations < PASSWORD_MIN_ITERATIONS ||
    iterations > PASSWORD_MAX_ITERATIONS ||
    !salt ||
    !hash
  ) {
    return false;
  }
  if (
    salt.length !== PASSWORD_SALT_HEX_LENGTH ||
    hash.length !== PASSWORD_HASH_HEX_LENGTH ||
    !/^[a-f0-9]+$/i.test(salt) ||
    !/^[a-f0-9]+$/i.test(hash)
  ) {
    return false;
  }

  const candidate = crypto.pbkdf2Sync(
    String(password),
    salt,
    iterations,
    Buffer.from(hash, 'hex').length,
    PASSWORD_DIGEST
  ).toString('hex');
  return timingSafeEqualHex(candidate, hash);
}
function shouldUpgradePassword(storedHash) {
  return typeof storedHash !== 'string' || !storedHash.startsWith('pbkdf2$');
}
function generateToken() {
  return crypto.randomBytes(32).toString('hex');
}
function getUserIdFromToken(req) {
  const auth = getAuthToken(req);
  if (!auth) return null;
  const sessions = readSessionsSafe();
  const users = readUsers();
  const validUserIds = new Set(
    users
      .map(getRecordId)
      .filter((userId) => userId !== null)
  );
  if (cleanupExpiredSessions(sessions, validUserIds)) {
    writeSessionsOrThrow(sessions);
  }
  const userId = getSessionUserId(sessions[auth]);
  if (!userId && sessions[auth]) {
    delete sessions[auth];
    writeSessionsOrThrow(sessions);
    return null;
  }
  if (!userId) return null;
  return userId;
}

function getAuthToken(req) {
  const auth = req.headers['authorization'];
  if (!auth || typeof auth !== 'string') return null;
  const trimmed = auth.trim();
  const bearerMatch = trimmed.match(/^Bearer\s+(.+)$/i);
  const token = (bearerMatch ? bearerMatch[1].trim() : trimmed).toLowerCase();
  return SESSION_TOKEN_PATTERN.test(token) ? token : null;
}

function getNextId(items, count = 1) {
  const maxId = items.reduce((max, item) => {
    const id = getRecordId(item);
    return Math.max(max, id || 0);
  }, 0);
  if (!Number.isSafeInteger(count) || count < 1 || maxId > Number.MAX_SAFE_INTEGER - count) {
    return null;
  }
  return maxId + 1;
}

function isRecordObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value);
}

function getRecordId(record) {
  if (!isRecordObject(record)) return null;
  return parseStoredPositiveInteger(record.id);
}

function getRecordUserId(record) {
  if (!isRecordObject(record)) return null;
  return parseStoredPositiveInteger(record.userId);
}

function parseStoredPositiveInteger(value) {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? value : null;
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  return null;
}

function belongsToUser(record, userId) {
  if (!isRecordObject(record) || getRecordId(record) === null) return false;
  return getRecordUserId(record) === userId;
}

function getNextUserId(users, tasks) {
  const maxUserId = users.reduce((max, user) => Math.max(max, getRecordId(user) || 0), 0);
  const maxTaskUserId = tasks.reduce((max, task) => Math.max(max, getRecordUserId(task) || 0), 0);
  const maxId = Math.max(maxUserId, maxTaskUserId);
  return maxId >= Number.MAX_SAFE_INTEGER ? null : maxId + 1;
}

function normalizeEmailValue(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function getUserEmail(user) {
  return isRecordObject(user) ? normalizeEmailValue(user.email) : '';
}

function getUserName(user, fallback = 'User') {
  if (!isRecordObject(user) || typeof user.name !== 'string') return fallback;
  const name = normalizeInputText(user.name);
  return name && name.length <= NAME_MAX_LENGTH ? name : fallback;
}

function getUserTasks(userId) {
  return readTasks()
    .filter((task) => belongsToUser(task, userId))
    .map(normalizeTaskForResponse);
}

function parsePositiveId(value) {
  if (!/^\d+$/.test(String(value))) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function parseQueryParam(value, { name, maxLength }) {
  if (value === undefined) return { ok: true, value: '' };
  if (typeof value !== 'string') {
    return { ok: false, error: `${name} must be a string.` };
  }
  if (maxLength > 0 && value.length > maxLength) {
    return { ok: false, error: `${name} must be ${maxLength} characters or fewer.` };
  }
  return { ok: true, value };
}

function normalizeSearchQuery(value) {
  return normalizeInputText(value, SEARCH_MAX_LENGTH).toLowerCase();
}

function validateTaskInput(task = {}) {
  const errors = [];
  const payload = task && typeof task === 'object' && !Array.isArray(task) ? task : {};
  if (payload !== task) errors.push("Task payload must be an object.");

  const title = normalizeInputText(payload.title);
  const description = normalizeInputText(payload.description);
  if (title.length < 1) errors.push("Title is required.");
  if (title.length > TITLE_MAX_LENGTH) errors.push(`Title must be ${TITLE_MAX_LENGTH} characters or fewer.`);
  if (description.length < 1) errors.push("Description is required.");
  if (description.length > DESCRIPTION_MAX_LENGTH) errors.push(`Description must be ${DESCRIPTION_MAX_LENGTH} characters or fewer.`);
  if (payload.completed !== undefined && typeof payload.completed !== "boolean") errors.push("completed must be a boolean.");

  const priorityValidation = validatePriority(payload.priority);
  if (!priorityValidation.ok) errors.push("Invalid priority.");

  const dueDateValidation = normalizeDueDate(payload.dueDate);
  if (!dueDateValidation.ok) errors.push("Invalid due date.");

  return {
    ok: errors.length === 0,
    errors,
    normalized: {
      title,
      description,
      completed: normalizeCompleted(payload.completed),
      priority: priorityValidation.value,
      dueDate: dueDateValidation.value
    }
  };
}

function validatePriority(priority) {
  if (priority === undefined || priority === null) {
    return { ok: true, value: 'medium' };
  }
  if (typeof priority !== "string") return { ok: false, value: 'medium' };
  const normalized = priority.trim().toLowerCase();
  if (!normalized) return { ok: true, value: 'medium' };
  return {
    ok: TASK_PRIORITIES.includes(normalized),
    value: TASK_PRIORITIES.includes(normalized) ? normalized : 'medium'
  };
}

function normalizePriority(priority) {
  if (!priority || typeof priority !== "string") return "medium";
  const normalized = priority.trim().toLowerCase();
  return TASK_PRIORITIES.includes(normalized) ? normalized : "medium";
}

function normalizeDueDate(dueDate) {
  if (dueDate === undefined || dueDate === null) {
    return { ok: true, value: null };
  }

  if (typeof dueDate !== 'string') {
    return { ok: false, value: null };
  }

  const normalized = dueDate.trim();
  if (!normalized) {
    return { ok: true, value: null };
  }

  if (/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    if (!isValidDateOnly(normalized)) {
      return { ok: false, value: null };
    }
    return { ok: true, value: normalized };
  }

  if (!ISO_DATE_TIME_PATTERN.test(normalized)) {
    return { ok: false, value: null };
  }

  const datePrefix = normalized.slice(0, 10);
  if (!isValidDateOnly(datePrefix)) {
    return { ok: false, value: null };
  }

  const parsed = new Date(normalized);
  if (isNaN(parsed.getTime())) {
    return { ok: false, value: null };
  }
  return { ok: true, value: parsed.toISOString() };
}

function isValidDateOnly(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const [, yearValue, monthValue, dayValue] = match;
  const year = Number(yearValue);
  const month = Number(monthValue);
  const day = Number(dayValue);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day;
}

function getDueDateTime(dueDate) {
  if (!dueDate) return Number.MAX_SAFE_INTEGER;
  const normalized = String(dueDate).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(normalized) && isValidDateOnly(normalized)) {
    const [, yearValue, monthValue, dayValue] = /^(\d{4})-(\d{2})-(\d{2})$/.exec(normalized);
    return new Date(Number(yearValue), Number(monthValue) - 1, Number(dayValue), 23, 59, 59, 999).getTime();
  }
  const time = getIsoDateTimeMs(normalized);
  return time === null ? Number.MAX_SAFE_INTEGER : time;
}

function getDateTime(value, fallback = 0) {
  const time = getIsoDateTimeMs(value);
  return time === null ? fallback : time;
}

function normalizeDateTime(value) {
  const time = getIsoDateTimeMs(value);
  return time === null ? null : new Date(time).toISOString();
}

function getIsoDateTimeMs(value) {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  if (!ISO_DATE_TIME_PATTERN.test(normalized)) return null;
  if (!isValidDateOnly(normalized.slice(0, 10))) return null;
  const time = new Date(normalized).getTime();
  return Number.isFinite(time) ? time : null;
}

function normalizeTextField(value, maxLength) {
  if (typeof value !== 'string') return '';
  return normalizeInputText(value, maxLength);
}

function normalizeInputText(value, maxLength = Number.MAX_SAFE_INTEGER) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLength);
}

function normalizeCompleted(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') return value.trim().toLowerCase() === 'true';
  return false;
}

function normalizeTaskFilter(filter) {
  if (!filter || typeof filter !== 'string') return '';
  const normalized = filter.trim();
  if (!normalized) return '';
  const lowered = normalized.toLowerCase();
  if (['all', 'active', 'completed', 'overdue'].includes(lowered)) return lowered;
  if (['duesoon', 'due-soon', 'due_soon', 'due soon'].includes(lowered)) return 'dueSoon';
  return normalized;
}

function normalizeTaskSort(sort) {
  if (!sort || typeof sort !== 'string') return '';
  const normalized = sort.trim();
  const match = TASK_SORTS.find((candidate) => candidate.toLowerCase() === normalized.toLowerCase());
  return match || normalized;
}

function isDueSoonTask(task, now = Date.now()) {
  if (!task.dueDate || task.completed) return false;
  const dueTime = getDueDateTime(task.dueDate);
  return dueTime >= now && dueTime <= now + 3 * 24 * 60 * 60 * 1000;
}

function getFocusTask(tasks, now = Date.now()) {
  const priorityRank = { high: 0, medium: 1, low: 2 };
  const activeTasks = tasks.filter(task => !task.completed);
  if (!activeTasks.length) return null;

  const [task] = activeTasks.sort((left, right) => {
    const leftDue = getDueDateTime(left.dueDate);
    const rightDue = getDueDateTime(right.dueDate);
    const leftOverdue = left.dueDate && leftDue < now;
    const rightOverdue = right.dueDate && rightDue < now;
    if (leftOverdue !== rightOverdue) return leftOverdue ? -1 : 1;
    if (leftDue !== rightDue) return leftDue - rightDue;
    return (priorityRank[left.priority] ?? 1) - (priorityRank[right.priority] ?? 1);
  });

  return {
    id: task.id,
    title: task.title,
    priority: task.priority,
    dueDate: task.dueDate
  };
}

function normalizeTaskForResponse(task) {
  const dueDateValidation = normalizeDueDate(task.dueDate);
  const id = getRecordId(task);
  const userId = getRecordUserId(task);
  return {
    id,
    userId,
    title: normalizeTextField(task.title, TITLE_MAX_LENGTH),
    description: normalizeTextField(task.description, DESCRIPTION_MAX_LENGTH),
    completed: normalizeCompleted(task.completed),
    priority: normalizePriority(task.priority),
    dueDate: dueDateValidation.ok ? dueDateValidation.value : null,
    createdAt: normalizeDateTime(task.createdAt),
    updatedAt: normalizeDateTime(task.updatedAt)
  };
}

function isValidEmail(email) {
  return EMAIL_PATTERN.test(email);
}

function getClientKey(req) {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function rateLimit(name, max = AUTH_RATE_LIMIT_MAX, windowMs = AUTH_RATE_LIMIT_WINDOW_MS) {
  return (req, res, next) => {
    const now = Date.now();
    const key = `${name}:${getClientKey(req)}`;
    const bucket = rateLimitBuckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      rateLimitBuckets.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }

    bucket.count += 1;
    if (bucket.count > max) {
      const retryAfter = Math.ceil((bucket.resetAt - now) / 1000);
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({ error: ERROR_MESSAGES.TOO_MANY_ATTEMPTS });
    }
    return next();
  };
}

function createSession(user, validUsers = null) {
  const userId = getRecordId(user);
  if (!userId) return null;
  const sessions = readSessionsSafe();
  const now = Date.now();
  const token = createUniqueSessionToken(sessions);
  if (!token) return null;
  const validUserIds = Array.isArray(validUsers)
    ? new Set(validUsers.map(getRecordId).filter(Boolean))
    : null;
  cleanupExpiredSessions(sessions, validUserIds);
  pruneUserSessions(sessions, userId, MAX_SESSIONS_PER_USER - 1);
  sessions[token] = {
    userId,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + SESSION_TTL_MS).toISOString()
  };
  return writeSessions(sessions) ? token : null;
}

function pruneUserSessions(sessions, userId, maxExistingSessions) {
  const userSessions = Object.entries(sessions)
    .filter(([token, session]) => (
      SESSION_TOKEN_PATTERN.test(token) &&
      session &&
      typeof session === 'object' &&
      parseStoredPositiveInteger(session.userId) === userId
    ))
    .sort(([, left], [, right]) => getDateTime(left.createdAt) - getDateTime(right.createdAt));
  const pruneCount = userSessions.length - Math.max(0, maxExistingSessions);
  if (pruneCount <= 0) return false;
  userSessions.slice(0, pruneCount).forEach(([token]) => {
    delete sessions[token];
  });
  return true;
}

function createUniqueSessionToken(existingSessions) {
  for (let attempt = 0; attempt < TOKEN_GENERATION_ATTEMPTS; attempt += 1) {
    const token = generateToken();
    if (!Object.prototype.hasOwnProperty.call(existingSessions, token)) {
      return token;
    }
  }
  return null;
}

function buildDemoTasks(userId, existingTasks) {
  const now = new Date();
  const dateFromToday = (days) => {
    const date = new Date(now);
    date.setDate(date.getDate() + days);
    return date.toISOString();
  };
  const dateOnlyFromToday = (days) => {
    const date = new Date(now);
    date.setDate(date.getDate() + days);
    return formatDateOnlyLocal(date);
  };
  let nextId = getNextId(existingTasks, 4);
  if (!nextId) return null;
  return [
    {
      id: nextId++,
      userId,
      title: 'Review launch checklist',
      description: 'Confirm the core demo flow, export, and filter states before sharing.',
      completed: false,
      priority: 'high',
      dueDate: dateOnlyFromToday(-1),
      createdAt: dateFromToday(-4),
      updatedAt: dateFromToday(-1)
    },
    {
      id: nextId++,
      userId,
      title: 'Prepare stakeholder notes',
      description: 'Summarize what changed and capture two follow-up questions.',
      completed: false,
      priority: 'medium',
      dueDate: dateOnlyFromToday(1),
      createdAt: dateFromToday(-3),
      updatedAt: dateFromToday(-2)
    },
    {
      id: nextId++,
      userId,
      title: 'Archive completed setup',
      description: 'Keep one completed task visible so the status filters can be demonstrated.',
      completed: true,
      priority: 'low',
      dueDate: dateOnlyFromToday(-2),
      createdAt: dateFromToday(-5),
      updatedAt: dateFromToday(-1)
    },
    {
      id: nextId,
      userId,
      title: 'Export sample task list',
      description: 'Use the CSV export button after applying a priority filter.',
      completed: false,
      priority: 'high',
      dueDate: dateOnlyFromToday(3),
      createdAt: dateFromToday(-1),
      updatedAt: dateFromToday(-1)
    }
  ];
}

function formatDateOnlyLocal(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function seedDemoTasks(userId, existingTasks = null) {
  const tasks = existingTasks || readTasks();
  if (tasks.some(task => belongsToUser(task, userId))) return tasks;
  const demoTasks = buildDemoTasks(userId, tasks);
  if (!demoTasks) return null;
  const seededTasks = tasks.concat(demoTasks);
  if (!writeTasks(seededTasks)) return null;
  return seededTasks;
}

function rollbackUserCreation(users, user, options = {}) {
  const usersWithoutFailedSignup = users.filter(existingUser => existingUser.id !== user.id);
  if (!writeUsers(usersWithoutFailedSignup)) {
    console.error('Failed to rollback user creation.', user.email);
    return false;
  }
  if (options.removeTasks) {
    const userId = getRecordId(user);
    if (!userId) return true;
    try {
      const tasks = readTasks();
      const tasksWithoutUser = tasks.filter(task => !belongsToUser(task, userId));
      if (tasksWithoutUser.length !== tasks.length && !writeTasks(tasksWithoutUser)) {
        console.error('Failed to rollback user tasks.', user.email);
        return false;
      }
    } catch (err) {
      console.error('Failed to rollback user tasks.', err);
      return false;
    }
  }
  return true;
}

app.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok' });
});

// Signup
app.post('/signup', rateLimit('signup'), (req, res) => {
  const body = isRecordObject(req.body) ? req.body : {};
  if (
    typeof body.name !== 'string' ||
    typeof body.email !== 'string' ||
    typeof body.password !== 'string'
  ) {
    return res.status(400).json({ error: 'Name, email, and password required.' });
  }

  const name = normalizeInputText(body.name);
  const email = normalizeEmailValue(body.email);
  const password = body.password;
  if (!name || !email || typeof password !== 'string' || !password) {
    return res.status(400).json({ error: 'Name, email, and password required.' });
  }
  if (name.length > NAME_MAX_LENGTH) return res.status(400).json({ error: `Name must be ${NAME_MAX_LENGTH} characters or fewer.` });
  if (email.length > EMAIL_MAX_LENGTH) return res.status(400).json({ error: `Email must be ${EMAIL_MAX_LENGTH} characters or fewer.` });
  if (!isValidEmail(email)) return res.status(400).json({ error: 'Valid email required.' });
  if (password.length < PASSWORD_MIN_LENGTH) {
    return res.status(400).json({ error: `Password must be at least ${PASSWORD_MIN_LENGTH} characters.` });
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return res.status(400).json({ error: `Password must be ${PASSWORD_MAX_LENGTH} characters or fewer.` });
  }
  const users = readUsers();
  if (users.find(u => getUserEmail(u) === email)) return res.status(409).json({ error: 'Email already exists.' });
  let tasks;
  try {
    tasks = readTasks();
  } catch (err) {
    return res.status(500).json({ error: ERROR_MESSAGES.FAILED_TO_CREATE_DEFAULT_TASKS });
  }
  const userId = getNextUserId(users, tasks);
  if (!userId) return res.status(500).json({ error: ERROR_MESSAGES.FAILED_TO_ALLOCATE_ID });
  const user = { id: userId, name, email, password: hashPassword(password) };
  users.push(user);
  if (!writeUsers(users)) return res.status(500).json({ error: ERROR_MESSAGES.FAILED_TO_WRITE_USERS_FILE });
  // Add default task for new user.
  try {
    if (!tasks.some(t => belongsToUser(t, user.id))) {
      const now = new Date().toISOString();
      const taskId = getNextId(tasks);
      if (!taskId) {
        rollbackUserCreation(users, user);
        return res.status(500).json({ error: ERROR_MESSAGES.FAILED_TO_ALLOCATE_ID });
      }
      tasks.push({
        id: taskId,
        userId: user.id,
        title: 'Welcome to RisingCurve Tasks',
        description: 'Use this workspace to plan, prioritize, and track work.',
        completed: false,
        priority: 'medium',
        dueDate: null,
        createdAt: now,
        updatedAt: now
      });
      if (!writeTasks(tasks)) {
        rollbackUserCreation(users, user);
        return res.status(500).json({ error: ERROR_MESSAGES.FAILED_TO_CREATE_DEFAULT_TASKS });
      }
    }
  } catch (err) {
    rollbackUserCreation(users, user);
    return res.status(500).json({ error: ERROR_MESSAGES.FAILED_TO_CREATE_DEFAULT_TASKS });
  }
  res.status(201).json({ message: 'Signup successful.' });
});
// Login
app.post('/login', rateLimit('login'), (req, res) => {
  const body = isRecordObject(req.body) ? req.body : {};
  if (typeof body.email !== 'string' || typeof body.password !== 'string') {
    return res.status(400).json({ error: 'Email and password required.' });
  }

  const email = normalizeEmailValue(body.email);
  const password = body.password;
  if (!email || typeof password !== 'string' || !password) {
    return res.status(400).json({ error: 'Email and password required.' });
  }
  if (email.length > EMAIL_MAX_LENGTH) {
    return res.status(400).json({ error: `Email must be ${EMAIL_MAX_LENGTH} characters or fewer.` });
  }
  if (!isValidEmail(email)) return res.status(400).json({ error: 'Valid email required.' });
  if (password.length < PASSWORD_MIN_LENGTH) {
    return res.status(400).json({ error: `Password must be at least ${PASSWORD_MIN_LENGTH} characters.` });
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return res.status(400).json({ error: `Password must be ${PASSWORD_MAX_LENGTH} characters or fewer.` });
  }
  const users = readUsers();
  const userIndex = users.findIndex(u => getUserEmail(u) === email && verifyPassword(password, u.password));
  if (userIndex === -1) return res.status(401).json({ error: ERROR_MESSAGES.INVALID_CREDENTIALS });
  const user = users[userIndex];
  const userId = getRecordId(user);
  if (!userId) return res.status(500).json({ error: ERROR_MESSAGES.FAILED_TO_CREATE_SESSION });
  const name = getUserName(user);
  const shouldNormalizeUserId = user.id !== userId;
  const shouldNormalizeEmail = user.email !== email;
  const shouldNormalizeName = user.name !== name;
  const shouldUpgradeStoredPassword = shouldUpgradePassword(user.password);
  if (shouldUpgradeStoredPassword || shouldNormalizeUserId || shouldNormalizeEmail || shouldNormalizeName) {
    users[userIndex] = {
      ...user,
      id: userId,
      name,
      email,
      password: shouldUpgradeStoredPassword ? hashPassword(password) : user.password
    };
    if (!writeUsers(users)) return res.status(500).json({ error: ERROR_MESSAGES.FAILED_TO_WRITE_USERS_FILE });
  }
  const token = createSession({ ...user, id: userId }, users);
  if (!token) return res.status(500).json({ error: ERROR_MESSAGES.FAILED_TO_CREATE_SESSION });
  res.status(200).json({ token, name, email });
});

// Demo login creates local, non-secret sample data for quick prototype walkthroughs.
app.post('/demo-login', rateLimit('demo-login'), (req, res) => {
  if (!DEMO_ENABLED) return res.status(404).json({ error: 'Demo login is disabled.' });
  const users = readUsers();
  const tasks = readTasks();
  let userIndex = users.findIndex(u => getUserEmail(u) === 'demo@local.test');
  let user = userIndex === -1 ? null : users[userIndex];
  const isNewDemoUser = !user;
  if (!user) {
    const demoUserId = getNextUserId(users, tasks);
    if (!demoUserId) return res.status(500).json({ error: ERROR_MESSAGES.FAILED_TO_ALLOCATE_ID });
    user = {
      id: demoUserId,
      name: 'Demo User',
      email: 'demo@local.test',
      password: hashPassword(generateToken())
    };
    users.push(user);
    if (!writeUsers(users)) return res.status(500).json({ error: ERROR_MESSAGES.FAILED_TO_WRITE_USERS_FILE });
  } else {
    const demoUserId = getRecordId(user) || getNextUserId(users, tasks);
    if (!demoUserId) return res.status(500).json({ error: ERROR_MESSAGES.FAILED_TO_ALLOCATE_ID });
    const normalizedDemoName = getUserName(user, 'Demo User');
    if (user.id !== demoUserId || user.email !== 'demo@local.test' || user.name !== normalizedDemoName) {
      user = { ...user, id: demoUserId, name: normalizedDemoName, email: 'demo@local.test' };
      users[userIndex] = user;
      if (!writeUsers(users)) return res.status(500).json({ error: ERROR_MESSAGES.FAILED_TO_WRITE_USERS_FILE });
    }
  }
  if (!seedDemoTasks(user.id, tasks)) {
    if (isNewDemoUser) rollbackUserCreation(users, user);
    return res.status(500).json({ error: ERROR_MESSAGES.FAILED_TO_SEED_DEMO_TASKS });
  }
  const token = createSession(user, users);
  if (!token) {
    if (isNewDemoUser) rollbackUserCreation(users, user, { removeTasks: true });
    return res.status(500).json({ error: ERROR_MESSAGES.FAILED_TO_CREATE_SESSION });
  }
  res.status(200).json({ token, name: getUserName(user, 'Demo User'), email: 'demo@local.test' });
});

// Logout
app.post('/logout', (req, res) => {
  const auth = getAuthToken(req);
  if (!auth) return res.status(200).json({ message: 'Logged out.' });
  const sessions = readSessionsSafe();
  if (Object.prototype.hasOwnProperty.call(sessions, auth)) {
    delete sessions[auth];
    if (!writeSessions(sessions)) return res.status(500).json({ error: ERROR_MESSAGES.FAILED_TO_WRITE_SESSIONS_FILE });
  }
  res.status(200).json({ message: 'Logged out.' });
});

// Middleware for auth
function requireAuth(req, res, next) {
  const userId = getUserIdFromToken(req);
  if (!userId) return res.status(401).json({ error: ERROR_MESSAGES.UNAUTHORIZED });
  req.userId = userId;
  next();
}

// GET /tasks - Retrieve all task items, with optional search/filter/sort
app.get('/tasks', requireAuth, (req, res) => {
  let tasks = getUserTasks(req.userId);
  const searchValue = parseQueryParam(req.query.search, {
    name: 'Search',
    maxLength: SEARCH_MAX_LENGTH
  });
  if (!searchValue.ok) return res.status(400).json({ error: searchValue.error });

  const filterValue = parseQueryParam(req.query.filter, {
    name: 'Filter',
    maxLength: QUERY_PARAM_MAX_LENGTH
  });
  if (!filterValue.ok) return res.status(400).json({ error: filterValue.error });

  const sortValue = parseQueryParam(req.query.sort, {
    name: 'Sort',
    maxLength: QUERY_PARAM_MAX_LENGTH
  });
  if (!sortValue.ok) return res.status(400).json({ error: sortValue.error });

  const priorityValue = parseQueryParam(req.query.priority, {
    name: 'Priority',
    maxLength: QUERY_PARAM_MAX_LENGTH
  });
  if (!priorityValue.ok) return res.status(400).json({ error: priorityValue.error });

  const filter = normalizeTaskFilter(filterValue.value);
  const sort = normalizeTaskSort(sortValue.value);
  const priority = priorityValue.value.toLowerCase().trim();
  const search = normalizeSearchQuery(searchValue.value);
  if (search) {
    tasks = tasks.filter(t => t.title.toLowerCase().includes(search) || t.description.toLowerCase().includes(search));
  }
  if (filter && !TASK_FILTERS.includes(filter)) return res.status(400).json({ error: 'Invalid filter.' });
  if (sort && !TASK_SORTS.includes(sort)) return res.status(400).json({ error: 'Invalid sort.' });
  if (filter === 'completed') tasks = tasks.filter(t => t.completed);
  if (filter === 'active') tasks = tasks.filter(t => !t.completed);
  if (filter === 'overdue') {
    const now = Date.now();
    tasks = tasks.filter(t => !t.completed && t.dueDate && getDueDateTime(t.dueDate) < now);
  }
  if (filter === 'dueSoon') {
    const now = Date.now();
    tasks = tasks.filter(t => isDueSoonTask(t, now));
  }
  if (priority) {
    const priorityValidation = validatePriority(priority);
    if (!priorityValidation.ok) return res.status(400).json({ error: 'Invalid priority.' });
    tasks = tasks.filter(t => (t.priority || 'medium') === priorityValidation.value);
  }
  if (sort === 'title') tasks = tasks.sort((a, b) => a.title.localeCompare(b.title));
  if (sort === 'createdAt') tasks = tasks.sort((a, b) => getDateTime(b.createdAt) - getDateTime(a.createdAt));
  if (sort === 'updatedAt') tasks = tasks.sort((a, b) => getDateTime(b.updatedAt) - getDateTime(a.updatedAt));
  if (sort === 'dueDate') {
    tasks = tasks.sort((a, b) => {
      const aTime = getDueDateTime(a.dueDate);
      const bTime = getDueDateTime(b.dueDate);
      return aTime - bTime;
    });
  }
  if (sort === 'priority') {
    const priorityRank = { low: 1, medium: 2, high: 3 };
    tasks = tasks.sort((a, b) => {
      const right = priorityRank[(b.priority || 'medium')] || 2;
      const left = priorityRank[(a.priority || 'medium')] || 2;
      if (right === left) return getDateTime(b.updatedAt) - getDateTime(a.updatedAt);
      return right - left;
    });
  }
  res.status(200).json(tasks);
});
// GET /tasks/stats - summary stats for dashboard
app.get('/tasks/stats', requireAuth, (req, res) => {
  const tasks = getUserTasks(req.userId);
  const now = Date.now();
  const byPriority = { low: 0, medium: 0, high: 0 };
  tasks.forEach((task) => {
    const p = task.priority || 'medium';
    byPriority[p] = (byPriority[p] || 0) + 1;
  });
  res.status(200).json({
    total: tasks.length,
    completed: tasks.filter(t => t.completed).length,
    active: tasks.filter(t => !t.completed).length,
    overdue: tasks.filter(t => !t.completed && t.dueDate && getDueDateTime(t.dueDate) < now).length,
    dueSoon: tasks.filter(t => isDueSoonTask(t, now)).length,
    byPriority,
    focusTask: getFocusTask(tasks, now)
  });
});

// GET /tasks/:id - Retrieve a specific task item by ID
app.get('/tasks/:id', requireAuth, (req, res) => {
  const taskID = parsePositiveId(req.params.id);
  if (!taskID) return res.status(400).json({ error: 'Invalid task id.' });
  const tasks = readTasks();
  const task = tasks.find((x) => belongsToUser(x, req.userId) && getRecordId(x) === taskID);
  if (task) {
    res.status(200).json(normalizeTaskForResponse(task));
  } else {
    res.status(404).send({ error: ERROR_MESSAGES.RECORD_NOT_FOUND });
  }
});

// POST /tasks - Create a new task item
app.post('/tasks', requireAuth, (req, res) => {
  const tasks = readTasks();
  const validation = validateTaskInput(req.body);
  if (!validation.ok) return res.status(400).json({ error: validation.errors.join(' ') });
  const now = new Date().toISOString();
  const taskId = getNextId(tasks);
  if (!taskId) return res.status(500).json({ error: ERROR_MESSAGES.FAILED_TO_ALLOCATE_ID });
  const newTask = {
    id: taskId,
    userId: req.userId,
    title: validation.normalized.title,
    description: validation.normalized.description,
    completed: validation.normalized.completed,
    priority: validation.normalized.priority,
    dueDate: validation.normalized.dueDate,
    createdAt: now,
    updatedAt: now,
  };
  tasks.push(newTask);
  if (!writeTasks(tasks, res)) return;
  res.status(201).json(newTask);
});

// PUT /tasks/:id - Update an existing task item by ID
app.put('/tasks/:id', requireAuth, (req, res) => {
  const tasks = readTasks();
  const taskID = parsePositiveId(req.params.id);
  if (!taskID) return res.status(400).json({ error: 'Invalid task id.' });
  const taskIndex = tasks.findIndex((data) => belongsToUser(data, req.userId) && getRecordId(data) === taskID);
  if (taskIndex !== -1) {
    const validation = validateTaskInput(req.body);
    if (!validation.ok) return res.status(400).json({ error: validation.errors.join(' ') });
    const existingTask = normalizeTaskForResponse(tasks[taskIndex]);
    const now = new Date().toISOString();
    const updatedTask = {
      id: taskID,
      userId: req.userId,
      title: validation.normalized.title,
      description: validation.normalized.description,
      completed: validation.normalized.completed,
      priority: validation.normalized.priority,
      dueDate: validation.normalized.dueDate,
      createdAt: existingTask.createdAt || now,
      updatedAt: now,
    };
    tasks[taskIndex] = updatedTask;
    if (!writeTasks(tasks, res)) return;
    res.status(200).json(updatedTask);
  } else {
    res.status(404).json({ error: ERROR_MESSAGES.RECORD_NOT_FOUND });
  }
});

// PATCH /tasks/:id/toggle - Toggle completion status
app.patch('/tasks/:id/toggle', requireAuth, (req, res) => {
  const tasks = readTasks();
  const taskID = parsePositiveId(req.params.id);
  if (!taskID) return res.status(400).json({ error: 'Invalid task id.' });
  const taskIndex = tasks.findIndex((data) => belongsToUser(data, req.userId) && getRecordId(data) === taskID);
  if (taskIndex !== -1) {
    const existingTask = normalizeTaskForResponse(tasks[taskIndex]);
    const now = new Date().toISOString();
    const updatedTask = {
      ...existingTask,
      id: taskID,
      userId: req.userId,
      createdAt: existingTask.createdAt || now,
      completed: !existingTask.completed,
      updatedAt: now
    };
    tasks[taskIndex] = updatedTask;
    if (!writeTasks(tasks, res)) return;
    res.status(200).json(updatedTask);
  } else {
    res.status(404).json({ error: ERROR_MESSAGES.RECORD_NOT_FOUND });
  }
});

// DELETE /tasks/:id - Delete a task item by ID
app.delete('/tasks/:id', requireAuth, (req, res) => {
  const tasks = readTasks();
  const taskID = parsePositiveId(req.params.id);
  if (!taskID) return res.status(400).json({ error: 'Invalid task id.' });
  const index = tasks.findIndex((x) => belongsToUser(x, req.userId) && getRecordId(x) === taskID);
  if (index !== -1) {
    const deleted = tasks.splice(index, 1);
    if (!writeTasks(tasks, res)) return;
    res.status(200).json(normalizeTaskForResponse(deleted[0]));
  } else {
    res.status(404).json({ error: ERROR_MESSAGES.RECORD_NOT_FOUND });
  }
});

app.get("/", (req, res) => {
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, "index.html"));
});

app.use((req, res) => {
  res.status(404).json({ error: ERROR_MESSAGES.NOT_FOUND });
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || 500;
  if (status >= 500) {
    console.error(err);
  }
  res.status(status).json({ error: err.exposeMessage || 'Internal server error.' });
});

if (require.main === module) {
  const server = app.listen(PORT, () => {
    console.log(`App is listening on http://localhost:${PORT}`);
  });

  function shutdown(signal) {
    console.log(`Received ${signal}; closing HTTP server.`);
    server.close((err) => {
      if (err) {
        console.error('HTTP server shutdown failed:', err.message);
        process.exit(1);
      }
      process.exit(0);
    });
    setTimeout(() => {
      console.error('HTTP server shutdown timed out.');
      process.exit(1);
    }, 10000).unref();
  }

  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

module.exports = app;
