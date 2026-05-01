const express = require("express");
const fs = require("fs");
const cors = require("cors");
const path = require("path");
const crypto = require('crypto');

const app = express();
const PORT = process.env.PORT || 3000;
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data'));
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const TODO_PRIORITIES = ["low", "medium", "high"];
const TODO_FILTERS = ["active", "completed", "overdue"];
const TODO_SORTS = ["createdAt", "updatedAt", "title", "dueDate", "priority"];
const TITLE_MAX_LENGTH = 120;
const DESCRIPTION_MAX_LENGTH = 1200;
const SEARCH_MAX_LENGTH = 120;
const NAME_MAX_LENGTH = 80;
const PASSWORD_MIN_LENGTH = 8;
const SESSION_TTL_MS = getPositiveIntegerEnv('SESSION_TTL_MS', 24 * 60 * 60 * 1000);
const PASSWORD_ITERATIONS = 210000;
const PASSWORD_KEYLEN = 32;
const PASSWORD_DIGEST = 'sha256';
const AUTH_RATE_LIMIT_WINDOW_MS = getPositiveIntegerEnv('AUTH_RATE_LIMIT_WINDOW_MS', 15 * 60 * 1000);
const AUTH_RATE_LIMIT_MAX = getPositiveIntegerEnv('AUTH_RATE_LIMIT_MAX', 30);
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map(origin => origin.trim())
  .filter(Boolean);
const DEMO_ENABLED = process.env.ENABLE_DEMO === 'true' ||
  (process.env.ENABLE_DEMO !== 'false' && !IS_PRODUCTION);
const rateLimitBuckets = new Map();

app.disable('x-powered-by');
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});
app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json({ limit: '32kb' }));
app.use((err, req, res, next) => {
  if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
    return res.status(400).json({ error: 'Invalid JSON body.' });
  }
  return next(err);
});
app.use(cors({
  origin(origin, callback) {
    if (!IS_PRODUCTION || !origin || ALLOWED_ORIGINS.includes(origin)) {
      return callback(null, true);
    }
    return callback(null, false);
  }
}));

const TODOS_FILE = path.join(DATA_DIR, 'todos.json');
const USERS_FILE = path.join(DATA_DIR, 'users.json');
const SESSIONS_FILE = path.join(DATA_DIR, 'sessions.json');

function getPositiveIntegerEnv(name, fallback) {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function readJsonFile(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const data = fs.readFileSync(filePath, "utf8");
    return JSON.parse(data);
  } catch (err) {
    console.error(`Failed to read ${path.basename(filePath)}:`, err.message);
    const dataError = new Error(`Unable to read ${path.basename(filePath)}.`);
    dataError.status = 500;
    dataError.exposeMessage = 'Stored data is unavailable. Check the local JSON files.';
    throw dataError;
  }
}

function writeJsonFile(filePath, value, res = null) {
  try {
    ensureDataDir();
    const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(value, null, 2));
    fs.renameSync(tempPath, filePath);
    return true;
  } catch (err) {
    console.error(`Failed to write ${path.basename(filePath)}:`, err);
    if (res) res.status(500).json({ error: `Failed to write ${path.basename(filePath)}.` });
    return false;
  }
}

function readTodos() {
  const todos = readJsonFile(TODOS_FILE, []);
  return Array.isArray(todos) ? todos : [];
}

function writeTodos(todos, res = null) {
  return writeJsonFile(TODOS_FILE, todos, res);
}

function readUsers() {
  const users = readJsonFile(USERS_FILE, []);
  return Array.isArray(users) ? users : [];
}
function writeUsers(users) {
  return writeJsonFile(USERS_FILE, users);
}
function readSessions() {
  const sessions = readJsonFile(SESSIONS_FILE, {});
  return sessions && typeof sessions === 'object' && !Array.isArray(sessions) ? sessions : {};
}
function writeSessions(sessions) {
  return writeJsonFile(SESSIONS_FILE, sessions);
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
  const iterations = Number(parts[1]);
  const salt = parts[2];
  const hash = parts[3];
  if (!Number.isInteger(iterations) || iterations < 100000 || !salt || !hash) return false;
  if (!/^[a-f0-9]+$/i.test(salt) || !/^[a-f0-9]+$/i.test(hash) || hash.length % 2 !== 0) return false;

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
function getSessionUserId(session) {
  if (typeof session === 'number') return session;
  if (!session || typeof session !== 'object') return null;
  if (session.expiresAt && new Date(session.expiresAt).getTime() <= Date.now()) return null;
  return session.userId || null;
}
function cleanupExpiredSessions(sessions) {
  let didChange = false;
  Object.entries(sessions).forEach(([token, session]) => {
    if (typeof session === 'object' && session?.expiresAt && new Date(session.expiresAt).getTime() <= Date.now()) {
      delete sessions[token];
      didChange = true;
    }
  });
  return didChange;
}
function getUserIdFromToken(req) {
  const auth = getAuthToken(req);
  if (!auth) return null;
  const sessions = readSessions();
  const userId = getSessionUserId(sessions[auth]);
  if (!userId && sessions[auth]) {
    delete sessions[auth];
    writeSessions(sessions);
  }
  return userId;
}

function getAuthToken(req) {
  const auth = req.headers['authorization'];
  if (!auth || typeof auth !== 'string') return null;
  const trimmed = auth.trim();
  const bearerMatch = trimmed.match(/^Bearer\s+(.+)$/i);
  return bearerMatch ? bearerMatch[1].trim() : trimmed;
}

function getNextId(items) {
  return items.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0) + 1;
}

function parsePositiveId(value) {
  if (!/^\d+$/.test(String(value))) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function validateTodoInput(todo = {}) {
  const errors = [];
  if (!todo.title || typeof todo.title !== "string") errors.push("Title is required.");
  if (!todo.description || typeof todo.description !== "string") errors.push("Description is required.");
  const title = (todo.title || "").trim();
  const description = (todo.description || "").trim();
  if (title.length < 1) errors.push("Title is required.");
  if (title.length > TITLE_MAX_LENGTH) errors.push(`Title must be ${TITLE_MAX_LENGTH} characters or fewer.`);
  if (description.length < 1) errors.push("Description is required.");
  if (description.length > DESCRIPTION_MAX_LENGTH) errors.push(`Description must be ${DESCRIPTION_MAX_LENGTH} characters or fewer.`);
  if (todo.completed !== undefined && typeof todo.completed !== "boolean") errors.push("completed must be a boolean.");

  const priorityValidation = validatePriority(todo.priority);
  if (!priorityValidation.ok) errors.push("Invalid priority.");

  const dueDateValidation = normalizeDueDate(todo.dueDate);
  if (!dueDateValidation.ok) errors.push("Invalid due date.");

  return {
    ok: errors.length === 0,
    errors,
    normalized: {
      title,
      description,
      completed: !!todo.completed,
      priority: priorityValidation.value,
      dueDate: dueDateValidation.value
    }
  };
}

function validatePriority(priority) {
  if (priority === undefined || priority === null || String(priority).trim() === '') {
    return { ok: true, value: 'medium' };
  }
  if (typeof priority !== "string") return { ok: false, value: 'medium' };
  const normalized = priority.trim().toLowerCase();
  return {
    ok: TODO_PRIORITIES.includes(normalized),
    value: TODO_PRIORITIES.includes(normalized) ? normalized : 'medium'
  };
}

function normalizePriority(priority) {
  if (!priority || typeof priority !== "string") return "medium";
  const normalized = priority.trim().toLowerCase();
  return TODO_PRIORITIES.includes(normalized) ? normalized : "medium";
}

function normalizeDueDate(dueDate) {
  if (dueDate === undefined || dueDate === null || String(dueDate).trim() === "") {
    return { ok: true, value: null };
  }

  const normalized = String(dueDate).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(normalized)) {
    const parsedDateOnly = new Date(`${normalized}T00:00:00.000Z`);
    if (isNaN(parsedDateOnly.getTime())) {
      return { ok: false, value: null };
    }
    return { ok: true, value: normalized };
  }

  const parsed = new Date(normalized);
  if (isNaN(parsed.getTime())) {
    return { ok: false, value: null };
  }
  return { ok: true, value: parsed.toISOString() };
}

function getDueDateTime(dueDate) {
  if (!dueDate) return Number.MAX_SAFE_INTEGER;
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(dueDate))) {
    return new Date(`${dueDate}T23:59:59.999Z`).getTime();
  }
  return new Date(dueDate).getTime();
}

function normalizeTodoForResponse(todo) {
  const dueDateValidation = normalizeDueDate(todo.dueDate);
  return {
    ...todo,
    title: typeof todo.title === 'string' ? todo.title : '',
    description: typeof todo.description === 'string' ? todo.description : '',
    completed: Boolean(todo.completed),
    priority: normalizePriority(todo.priority),
    dueDate: dueDateValidation.ok ? dueDateValidation.value : null
  };
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function getClientKey(req) {
  return req.ip || req.headers['x-forwarded-for'] || req.socket?.remoteAddress || 'unknown';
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
      return res.status(429).json({ error: 'Too many attempts. Try again later.' });
    }
    return next();
  };
}

function createSession(user) {
  const token = generateToken();
  const sessions = readSessions();
  const now = Date.now();
  if (cleanupExpiredSessions(sessions)) {
    writeSessions(sessions);
  }
  sessions[token] = {
    userId: user.id,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(now + SESSION_TTL_MS).toISOString()
  };
  return writeSessions(sessions) ? token : null;
}

function buildDemoTodos(userId, existingTodos) {
  const now = new Date();
  const dateFromToday = (days) => {
    const date = new Date(now);
    date.setDate(date.getDate() + days);
    return date.toISOString();
  };
  const dateOnlyFromToday = (days) => dateFromToday(days).slice(0, 10);
  let nextId = getNextId(existingTodos);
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

function seedDemoTodos(userId) {
  const todos = readTodos();
  if (todos.some(todo => todo.userId === userId)) return todos;
  const seededTodos = todos.concat(buildDemoTodos(userId, todos));
  if (!writeTodos(seededTodos)) return null;
  return seededTodos;
}

app.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok' });
});

// Signup
app.post('/signup', rateLimit('signup'), (req, res) => {
  const name = req.body.name ? String(req.body.name).trim() : '';
  const email = req.body.email ? String(req.body.email).trim().toLowerCase() : '';
  const password = req.body.password;
  if (!name || !email || typeof password !== 'string' || !password) {
    return res.status(400).json({ error: 'Name, email, and password required.' });
  }
  if (name.length > NAME_MAX_LENGTH) return res.status(400).json({ error: `Name must be ${NAME_MAX_LENGTH} characters or fewer.` });
  if (!isValidEmail(email)) return res.status(400).json({ error: 'Valid email required.' });
  if (password.length < PASSWORD_MIN_LENGTH) {
    return res.status(400).json({ error: `Password must be at least ${PASSWORD_MIN_LENGTH} characters.` });
  }
  const users = readUsers();
  if (users.find(u => u.email === email)) return res.status(409).json({ error: 'Email already exists.' });
  const user = { id: getNextId(users), name, email, password: hashPassword(password) };
  users.push(user);
  if (!writeUsers(users)) return res.status(500).json({ error: 'Failed to write users file.' });
  // Add default todo for new user
  const todos = readTodos();
  if (!todos.some(t => t.userId === user.id)) {
    todos.push({
      id: getNextId(todos),
      userId: user.id,
      title: 'Welcome to your To-Do List!',
      description: 'This is your first todo. You can edit or delete it.',
      completed: false,
      priority: 'medium',
      dueDate: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    });
    if (!writeTodos(todos, res)) return;
  }
  res.status(201).json({ message: 'Signup successful.' });
});
// Login
app.post('/login', rateLimit('login'), (req, res) => {
  const email = req.body.email ? String(req.body.email).trim().toLowerCase() : '';
  const password = req.body.password;
  if (!email || typeof password !== 'string' || !password) {
    return res.status(400).json({ error: 'Email and password required.' });
  }
  const users = readUsers();
  const userIndex = users.findIndex(u => u.email === email && verifyPassword(password, u.password));
  if (userIndex === -1) return res.status(401).json({ error: 'Invalid credentials.' });
  const user = users[userIndex];
  if (shouldUpgradePassword(user.password)) {
    users[userIndex] = { ...user, password: hashPassword(password) };
    if (!writeUsers(users)) return res.status(500).json({ error: 'Failed to update users file.' });
  }
  const token = createSession(user);
  if (!token) return res.status(500).json({ error: 'Failed to create session.' });
  res.status(200).json({ token, name: user.name, email: user.email });
});

// Demo login creates local, non-secret sample data for quick prototype walkthroughs.
app.post('/demo-login', rateLimit('demo-login'), (req, res) => {
  if (!DEMO_ENABLED) return res.status(404).json({ error: 'Demo login is disabled.' });
  const users = readUsers();
  let user = users.find(u => u.email === 'demo@local.test');
  if (!user) {
    user = {
      id: getNextId(users),
      name: 'Demo User',
      email: 'demo@local.test',
      password: hashPassword(generateToken())
    };
    users.push(user);
    if (!writeUsers(users)) return res.status(500).json({ error: 'Failed to write users file.' });
  }
  if (!seedDemoTodos(user.id)) return res.status(500).json({ error: 'Failed to seed demo todos.' });
  const token = createSession(user);
  if (!token) return res.status(500).json({ error: 'Failed to create session.' });
  res.status(200).json({ token, name: user.name, email: user.email });
});

// Logout
app.post('/logout', (req, res) => {
  const auth = getAuthToken(req);
  if (!auth) return res.status(400).json({ error: 'No token provided.' });
  const sessions = readSessions();
  delete sessions[auth];
  if (!writeSessions(sessions)) return res.status(500).json({ error: 'Failed to update sessions file.' });
  res.status(200).json({ message: 'Logged out.' });
});

// Middleware for auth
function requireAuth(req, res, next) {
  const userId = getUserIdFromToken(req);
  if (!userId) return res.status(401).json({ error: 'Unauthorized' });
  req.userId = userId;
  next();
}

// GET /todos - Retrieve all todo items, with optional search/filter/sort
app.get('/todos', requireAuth, (req, res) => {
  let todos = readTodos().filter(t => t.userId === req.userId).map(normalizeTodoForResponse);
  const { search, filter, sort, priority } = req.query;
  if (search) {
    const s = String(search).trim().toLowerCase();
    if (s.length > SEARCH_MAX_LENGTH) return res.status(400).json({ error: `Search must be ${SEARCH_MAX_LENGTH} characters or fewer.` });
    todos = todos.filter(t => t.title.toLowerCase().includes(s) || t.description.toLowerCase().includes(s));
  }
  if (filter && !TODO_FILTERS.includes(filter)) return res.status(400).json({ error: 'Invalid filter.' });
  if (sort && !TODO_SORTS.includes(sort)) return res.status(400).json({ error: 'Invalid sort.' });
  if (filter === 'completed') todos = todos.filter(t => t.completed);
  if (filter === 'active') todos = todos.filter(t => !t.completed);
  if (filter === 'overdue') {
    const now = Date.now();
    todos = todos.filter(t => !t.completed && t.dueDate && getDueDateTime(t.dueDate) < now);
  }
  if (priority) {
    const priorityValidation = validatePriority(priority);
    if (!priorityValidation.ok) return res.status(400).json({ error: 'Invalid priority.' });
    todos = todos.filter(t => (t.priority || 'medium') === priorityValidation.value);
  }
  if (sort === 'title') todos = todos.sort((a, b) => a.title.localeCompare(b.title));
  if (sort === 'createdAt') todos = todos.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  if (sort === 'updatedAt') todos = todos.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
  if (sort === 'dueDate') {
    todos = todos.sort((a, b) => {
      const aTime = getDueDateTime(a.dueDate);
      const bTime = getDueDateTime(b.dueDate);
      return aTime - bTime;
    });
  }
  if (sort === 'priority') {
    const priorityRank = { low: 1, medium: 2, high: 3 };
    todos = todos.sort((a, b) => {
      const right = priorityRank[(b.priority || 'medium')] || 2;
      const left = priorityRank[(a.priority || 'medium')] || 2;
      if (right === left) return new Date(b.updatedAt) - new Date(a.updatedAt);
      return right - left;
    });
  }
  res.status(200).json(todos);
});
// GET /todos/stats - summary stats for dashboard
app.get('/todos/stats', requireAuth, (req, res) => {
  const todos = readTodos().filter(t => t.userId === req.userId).map(normalizeTodoForResponse);
  const now = Date.now();
  const byPriority = { low: 0, medium: 0, high: 0 };
  todos.forEach((todo) => {
    const p = todo.priority || 'medium';
    byPriority[p] = (byPriority[p] || 0) + 1;
  });
  res.status(200).json({
    total: todos.length,
    completed: todos.filter(t => t.completed).length,
    active: todos.filter(t => !t.completed).length,
    overdue: todos.filter(t => !t.completed && t.dueDate && getDueDateTime(t.dueDate) < now).length,
    byPriority
  });
});

// GET /todos/:id - Retrieve a specific todo item by ID
app.get('/todos/:id', requireAuth, (req, res) => {
  const todoID = parsePositiveId(req.params.id);
  if (!todoID) return res.status(400).json({ error: 'Invalid todo id.' });
  const todos = readTodos();
  const todo = todos.find((x) => x.id === todoID && x.userId === req.userId);
  if (todo) {
    res.status(200).json(normalizeTodoForResponse(todo));
  } else {
    res.status(404).send({ error: 'Record Not Found!' });
  }
});

// POST /todos - Create a new todo item
app.post('/todos', requireAuth, (req, res) => {
  const todos = readTodos();
  const validation = validateTodoInput(req.body);
  if (!validation.ok) return res.status(400).json({ error: validation.errors.join(' ') });
  const newTodo = {
    id: getNextId(todos),
    userId: req.userId,
    title: validation.normalized.title,
    description: validation.normalized.description,
    completed: validation.normalized.completed,
    priority: validation.normalized.priority,
    dueDate: validation.normalized.dueDate,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  todos.push(newTodo);
  if (!writeTodos(todos, res)) return;
  res.status(201).json(newTodo);
});

// PUT /todos/:id - Update an existing todo item by ID
app.put('/todos/:id', requireAuth, (req, res) => {
  const todos = readTodos();
  const todoID = parsePositiveId(req.params.id);
  if (!todoID) return res.status(400).json({ error: 'Invalid todo id.' });
  const todoIndex = todos.findIndex((data) => data.id === todoID && data.userId === req.userId);
  if (todoIndex !== -1) {
    const validation = validateTodoInput(req.body);
    if (!validation.ok) return res.status(400).json({ error: validation.errors.join(' ') });
    const updatedTodo = {
      ...todos[todoIndex],
      title: validation.normalized.title,
      description: validation.normalized.description,
      completed: validation.normalized.completed,
      priority: validation.normalized.priority,
      dueDate: validation.normalized.dueDate,
      updatedAt: new Date().toISOString(),
    };
    todos[todoIndex] = updatedTodo;
    if (!writeTodos(todos, res)) return;
    res.status(200).json(updatedTodo);
  } else {
    res.status(404).json({ error: 'Record not found...' });
  }
});

// PATCH /todos/:id/toggle - Toggle completion status
app.patch('/todos/:id/toggle', requireAuth, (req, res) => {
  const todos = readTodos();
  const todoID = parsePositiveId(req.params.id);
  if (!todoID) return res.status(400).json({ error: 'Invalid todo id.' });
  const todoIndex = todos.findIndex((data) => data.id === todoID && data.userId === req.userId);
  if (todoIndex !== -1) {
    todos[todoIndex].completed = !todos[todoIndex].completed;
    todos[todoIndex].updatedAt = new Date().toISOString();
    if (!writeTodos(todos, res)) return;
    res.status(200).json(todos[todoIndex]);
  } else {
    res.status(404).json({ error: 'Record not found...' });
  }
});

// DELETE /todos/:id - Delete a todo item by ID
app.delete('/todos/:id', requireAuth, (req, res) => {
  const todos = readTodos();
  const todoID = parsePositiveId(req.params.id);
  if (!todoID) return res.status(400).json({ error: 'Invalid todo id.' });
  const index = todos.findIndex((x) => x.id === todoID && x.userId === req.userId);
  if (index !== -1) {
    const deleted = todos.splice(index, 1);
    if (!writeTodos(todos, res)) return;
    res.status(200).json(deleted[0]);
  } else {
    res.status(404).json({ error: 'Record Not Found' });
  }
});

app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "index.html"));
});

app.use((err, req, res, next) => {
  const status = err.status || 500;
  if (status >= 500) {
    console.error(err);
  }
  res.status(status).json({ error: err.exposeMessage || 'Internal server error.' });
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`App is listening on http://localhost:${PORT}`);
  });
}

module.exports = app;
