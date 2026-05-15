const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const request = require('supertest');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-api-'));
process.env.DATA_DIR = dataDir;

const app = require('../taskServer');

test.after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function readDataFile(name) {
  return fs.readFileSync(path.join(dataDir, name), 'utf8');
}

function writeDataFile(name, content) {
  fs.writeFileSync(path.join(dataDir, name), content);
}

function json(value) {
  return JSON.stringify(value, null, 2);
}

function localDateOnlyFromToday(days, base = new Date()) {
  const date = new Date(base);
  date.setDate(date.getDate() + days);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

test('health endpoint responds without authentication', async () => {
  const res = await request(app).get('/health').expect(200);
  assert.equal(res.body.status, 'ok');
  assert.equal(res.headers['x-powered-by'], undefined);
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
});

test('root app shell revalidates cached HTML', async () => {
  const res = await request(app).get('/').expect(200);
  assert.match(res.text, /<title>RisingCurve Tasks<\/title>/);
  assert.equal(res.headers['cache-control'], 'no-cache');
});

test('corrupted sessions storage is self-healed on login', async () => {
  const email = `healed-${Date.now()}@example.test`;
  const password = 'password123';

  await request(app)
    .post('/signup')
    .send({ name: 'Healed User', email, password })
    .expect(201);

  const sessionsFile = path.join(dataDir, 'sessions.json');
  fs.writeFileSync(sessionsFile, '{');

  const login = await request(app)
    .post('/login')
    .send({ email, password })
    .expect(200);

  const sessions = JSON.parse(fs.readFileSync(sessionsFile, 'utf8'));
  assert.equal(typeof sessions === 'object', true);
  assert.equal(typeof sessions[login.body.token], 'object');

  fs.writeFileSync(sessionsFile, '[]');
  const secondLogin = await request(app)
    .post('/login')
    .send({ email, password })
    .expect(200);
  const secondSessions = JSON.parse(fs.readFileSync(sessionsFile, 'utf8'));
  assert.equal(Array.isArray(secondSessions), false);
  assert.equal(typeof secondSessions[secondLogin.body.token], 'object');
});

test('invalid JSON and weak signup input return clear errors', async () => {
  const invalidJson = await request(app)
    .post('/login')
    .set('Content-Type', 'application/json')
    .send('{"email":')
    .expect(400);
  assert.equal(invalidJson.body.error, 'Invalid JSON body.');

  const oversizedBody = await request(app)
    .post('/login')
    .send({ email: `${'a'.repeat(33 * 1024)}@example.test`, password: 'password123' })
    .expect(413);
  assert.equal(oversizedBody.body.error, 'Request body is too large.');

  await request(app)
    .post('/signup')
    .send({ name: 'Demo Tester', email: 'not-an-email', password: 'password123' })
    .expect(400);

  await request(app)
    .post('/signup')
    .send({ name: 'Demo Tester', email: 'short-password@example.test', password: 'short' })
    .expect(400);
});

test('unknown routes return a JSON not-found response', async () => {
  const response = await request(app)
    .get('/missing-route')
    .expect(404);

  assert.equal(response.type, 'application/json');
  assert.equal(response.body.error, 'Not found.');
});

test('corrupted users and tasks storage are self-healed', async () => {
  const usersFile = path.join(dataDir, 'users.json');
  const tasksFile = path.join(dataDir, 'tasks.json');
  const email = `healed-read-${Date.now()}@example.test`;
  const password = 'password123';

  fs.writeFileSync(usersFile, '{');
  await request(app)
    .post('/signup')
    .send({ name: 'Read Healed User', email, password })
    .expect(201);

  const users = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
  assert.equal(Array.isArray(users), true);
  assert.ok(users.some(user => user.email === email));

  fs.writeFileSync(tasksFile, '{');
  const login = await request(app)
    .post('/login')
    .send({ email, password })
    .expect(200);

  const auth = { Authorization: `Bearer ${login.body.token}` };
  const tasks = await request(app)
    .get('/tasks')
    .set(auth)
    .expect(200);
  assert.equal(Array.isArray(tasks.body), true);

  const healedTasks = JSON.parse(fs.readFileSync(tasksFile, 'utf8'));
  assert.equal(Array.isArray(healedTasks), true);
});

test('legacy password hashes upgrade after successful login', async () => {
  const email = `legacy-${Date.now()}@example.test`;
  const password = 'password123';
  const legacyHash = crypto.createHash('sha256').update(password).digest('hex');
  writeDataFile('users.json', json([{ id: 100, name: 'Legacy User', email, password: legacyHash }]));

  await request(app)
    .post('/login')
    .send({ email, password })
    .expect(200);

  const users = JSON.parse(readDataFile('users.json'));
  assert.match(users[0].password, /^pbkdf2\$/);
});

test('auth endpoints rate limit repeated attempts', async () => {
  const modulePath = require.resolve('../taskServer');
  const originalDataDir = process.env.DATA_DIR;
  const originalRateLimitMax = process.env.AUTH_RATE_LIMIT_MAX;
  const rateLimitDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-api-rate-limit-'));

  process.env.DATA_DIR = rateLimitDataDir;
  process.env.AUTH_RATE_LIMIT_MAX = '2';
  delete require.cache[modulePath];
  const rateLimitedApp = require('../taskServer');

  try {
    for (let i = 0; i < 2; i += 1) {
      await request(rateLimitedApp)
        .post('/login')
        .send({ email: `missing-${i}@example.test`, password: 'password123' })
        .expect(401);
    }

    const limited = await request(rateLimitedApp)
      .post('/login')
      .send({ email: 'missing-final@example.test', password: 'password123' })
      .expect(429);

    assert.equal(limited.body.error, 'Too many attempts. Try again later.');
    assert.ok(limited.headers['retry-after']);
  } finally {
    delete require.cache[modulePath];
    if (originalDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = originalDataDir;
    }
    if (originalRateLimitMax === undefined) {
      delete process.env.AUTH_RATE_LIMIT_MAX;
    } else {
      process.env.AUTH_RATE_LIMIT_MAX = originalRateLimitMax;
    }
    fs.rmSync(rateLimitDataDir, { recursive: true, force: true });
  }
});

test('fractional rate limit env values fall back to safe defaults', async () => {
  const modulePath = require.resolve('../taskServer');
  const originalDataDir = process.env.DATA_DIR;
  const originalRateLimitMax = process.env.AUTH_RATE_LIMIT_MAX;
  const rateLimitDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-api-fractional-rate-limit-'));

  process.env.DATA_DIR = rateLimitDataDir;
  process.env.AUTH_RATE_LIMIT_MAX = '0.5';
  delete require.cache[modulePath];
  const fallbackRateLimitApp = require('../taskServer');

  try {
    await request(fallbackRateLimitApp)
      .post('/login')
      .send({ email: 'missing-fractional-1@example.test', password: 'password123' })
      .expect(401);

    await request(fallbackRateLimitApp)
      .post('/login')
      .send({ email: 'missing-fractional-2@example.test', password: 'password123' })
      .expect(401);
  } finally {
    delete require.cache[modulePath];
    if (originalDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = originalDataDir;
    }
    if (originalRateLimitMax === undefined) {
      delete process.env.AUTH_RATE_LIMIT_MAX;
    } else {
      process.env.AUTH_RATE_LIMIT_MAX = originalRateLimitMax;
    }
    fs.rmSync(rateLimitDataDir, { recursive: true, force: true });
  }
});

test('non-decimal numeric env values fall back to safe defaults', async () => {
  const modulePath = require.resolve('../taskServer');
  const originalDataDir = process.env.DATA_DIR;
  const originalRateLimitMax = process.env.AUTH_RATE_LIMIT_MAX;
  const rateLimitDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-api-non-decimal-rate-limit-'));

  process.env.DATA_DIR = rateLimitDataDir;
  process.env.AUTH_RATE_LIMIT_MAX = '1e0';
  delete require.cache[modulePath];
  const fallbackRateLimitApp = require('../taskServer');

  try {
    await request(fallbackRateLimitApp)
      .post('/login')
      .send({ email: 'missing-non-decimal-1@example.test', password: 'password123' })
      .expect(401);

    await request(fallbackRateLimitApp)
      .post('/login')
      .send({ email: 'missing-non-decimal-2@example.test', password: 'password123' })
      .expect(401);
  } finally {
    delete require.cache[modulePath];
    if (originalDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = originalDataDir;
    }
    if (originalRateLimitMax === undefined) {
      delete process.env.AUTH_RATE_LIMIT_MAX;
    } else {
      process.env.AUTH_RATE_LIMIT_MAX = originalRateLimitMax;
    }
    fs.rmSync(rateLimitDataDir, { recursive: true, force: true });
  }
});

test('unsafe numeric env values fall back to bounded defaults', async () => {
  const modulePath = require.resolve('../taskServer');
  const originalDataDir = process.env.DATA_DIR;
  const originalSessionTtl = process.env.SESSION_TTL_MS;
  const originalRateLimitMax = process.env.AUTH_RATE_LIMIT_MAX;
  const originalRateLimitWindow = process.env.AUTH_RATE_LIMIT_WINDOW_MS;
  const originalPort = process.env.PORT;
  const unsafeEnvDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-api-unsafe-env-'));

  process.env.DATA_DIR = unsafeEnvDataDir;
  process.env.PORT = '70000';
  process.env.SESSION_TTL_MS = '9999999999999999';
  process.env.AUTH_RATE_LIMIT_MAX = '1';
  process.env.AUTH_RATE_LIMIT_WINDOW_MS = '9999999999999999';
  delete require.cache[modulePath];
  const boundedEnvApp = require('../taskServer');

  try {
    assert.equal(boundedEnvApp.get('port'), 3000);

    await request(boundedEnvApp)
      .post('/login')
      .send({ email: 'missing-unsafe-env-1@example.test', password: 'password123' })
      .expect(401);

    const limited = await request(boundedEnvApp)
      .post('/login')
      .send({ email: 'missing-unsafe-env-2@example.test', password: 'password123' })
      .expect(429);
    assert.ok(Number(limited.headers['retry-after']) <= 900);

    const demoLogin = await request(boundedEnvApp)
      .post('/demo-login')
      .expect(200);
    const sessions = JSON.parse(fs.readFileSync(path.join(unsafeEnvDataDir, 'sessions.json'), 'utf8'));
    const expiresAt = new Date(sessions[demoLogin.body.token].expiresAt).getTime();
    const ttlRemaining = expiresAt - Date.now();
    assert.equal(Number.isFinite(expiresAt), true);
    assert.ok(ttlRemaining > 0);
    assert.ok(ttlRemaining <= 24 * 60 * 60 * 1000 + 5000);
  } finally {
    delete require.cache[modulePath];
    if (originalDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = originalDataDir;
    }
    if (originalSessionTtl === undefined) {
      delete process.env.SESSION_TTL_MS;
    } else {
      process.env.SESSION_TTL_MS = originalSessionTtl;
    }
    if (originalRateLimitMax === undefined) {
      delete process.env.AUTH_RATE_LIMIT_MAX;
    } else {
      process.env.AUTH_RATE_LIMIT_MAX = originalRateLimitMax;
    }
    if (originalRateLimitWindow === undefined) {
      delete process.env.AUTH_RATE_LIMIT_WINDOW_MS;
    } else {
      process.env.AUTH_RATE_LIMIT_WINDOW_MS = originalRateLimitWindow;
    }
    if (originalPort === undefined) {
      delete process.env.PORT;
    } else {
      process.env.PORT = originalPort;
    }
    fs.rmSync(unsafeEnvDataDir, { recursive: true, force: true });
  }
});

test('rate limit ignores forwarded IP unless trust proxy is enabled', async () => {
  const modulePath = require.resolve('../taskServer');
  const originalDataDir = process.env.DATA_DIR;
  const originalRateLimitMax = process.env.AUTH_RATE_LIMIT_MAX;
  const originalTrustProxy = process.env.TRUST_PROXY;
  const rateLimitDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-api-spoofed-forward-limit-'));

  process.env.AUTH_RATE_LIMIT_MAX = '1';
  process.env.DATA_DIR = rateLimitDataDir;
  delete process.env.TRUST_PROXY;

  delete require.cache[modulePath];
  const rateLimitedApp = require('../taskServer');

  try {
    await request(rateLimitedApp)
      .post('/login')
      .set('X-Forwarded-For', '203.0.113.10, 198.51.100.20')
      .send({ email: 'missing-forward@example.com', password: 'password123' })
      .expect(401);

    await request(rateLimitedApp)
      .post('/login')
      .set('X-Forwarded-For', '198.51.100.20, 203.0.113.10')
      .send({ email: 'missing-forward-2@example.com', password: 'password123' })
      .expect(429);
  } finally {
    delete require.cache[modulePath];
    if (originalDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = originalDataDir;
    }
    if (originalRateLimitMax === undefined) {
      delete process.env.AUTH_RATE_LIMIT_MAX;
    } else {
      process.env.AUTH_RATE_LIMIT_MAX = originalRateLimitMax;
    }
    if (originalTrustProxy === undefined) {
      delete process.env.TRUST_PROXY;
    } else {
      process.env.TRUST_PROXY = originalTrustProxy;
    }
    fs.rmSync(rateLimitDataDir, { recursive: true, force: true });
  }
});

test('rate limit can use forwarded IP when trust proxy is enabled', async () => {
  const modulePath = require.resolve('../taskServer');
  const originalDataDir = process.env.DATA_DIR;
  const originalRateLimitMax = process.env.AUTH_RATE_LIMIT_MAX;
  const originalTrustProxy = process.env.TRUST_PROXY;
  const rateLimitDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-api-trusted-forward-limit-'));

  process.env.AUTH_RATE_LIMIT_MAX = '1';
  process.env.DATA_DIR = rateLimitDataDir;
  process.env.TRUST_PROXY = 'true';

  delete require.cache[modulePath];
  const rateLimitedApp = require('../taskServer');

  try {
    await request(rateLimitedApp)
      .post('/login')
      .set('X-Forwarded-For', '203.0.113.10, 198.51.100.20')
      .send({ email: 'missing-forward@example.com', password: 'password123' })
      .expect(401);

    await request(rateLimitedApp)
      .post('/login')
      .set('X-Forwarded-For', '198.51.100.20, 203.0.113.10')
      .send({ email: 'missing-forward-2@example.com', password: 'password123' })
      .expect(401);

    await request(rateLimitedApp)
      .post('/login')
      .set('X-Forwarded-For', '203.0.113.10, 198.51.100.20')
      .send({ email: 'missing-forward-3@example.com', password: 'password123' })
      .expect(429);
  } finally {
    delete require.cache[modulePath];
    if (originalDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = originalDataDir;
    }
    if (originalRateLimitMax === undefined) {
      delete process.env.AUTH_RATE_LIMIT_MAX;
    } else {
      process.env.AUTH_RATE_LIMIT_MAX = originalRateLimitMax;
    }
    if (originalTrustProxy === undefined) {
      delete process.env.TRUST_PROXY;
    } else {
      process.env.TRUST_PROXY = originalTrustProxy;
    }
    fs.rmSync(rateLimitDataDir, { recursive: true, force: true });
  }
});

test('rate limit treats numeric trust proxy as a hop count', async () => {
  const modulePath = require.resolve('../taskServer');
  const originalDataDir = process.env.DATA_DIR;
  const originalRateLimitMax = process.env.AUTH_RATE_LIMIT_MAX;
  const originalTrustProxy = process.env.TRUST_PROXY;
  const rateLimitDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-api-hop-forward-limit-'));

  process.env.AUTH_RATE_LIMIT_MAX = '1';
  process.env.DATA_DIR = rateLimitDataDir;
  process.env.TRUST_PROXY = '1';

  delete require.cache[modulePath];
  const rateLimitedApp = require('../taskServer');

  try {
    await request(rateLimitedApp)
      .post('/login')
      .set('X-Forwarded-For', '203.0.113.10, 198.51.100.20')
      .send({ email: 'missing-hop-forward@example.com', password: 'password123' })
      .expect(401);

    await request(rateLimitedApp)
      .post('/login')
      .set('X-Forwarded-For', '203.0.113.10, 198.51.100.30')
      .send({ email: 'missing-hop-forward-2@example.com', password: 'password123' })
      .expect(401);

    await request(rateLimitedApp)
      .post('/login')
      .set('X-Forwarded-For', '203.0.113.10, 198.51.100.20')
      .send({ email: 'missing-hop-forward-3@example.com', password: 'password123' })
      .expect(429);
  } finally {
    delete require.cache[modulePath];
    if (originalDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = originalDataDir;
    }
    if (originalRateLimitMax === undefined) {
      delete process.env.AUTH_RATE_LIMIT_MAX;
    } else {
      process.env.AUTH_RATE_LIMIT_MAX = originalRateLimitMax;
    }
    if (originalTrustProxy === undefined) {
      delete process.env.TRUST_PROXY;
    } else {
      process.env.TRUST_PROXY = originalTrustProxy;
    }
    fs.rmSync(rateLimitDataDir, { recursive: true, force: true });
  }
});

test('rate limit ignores forwarded IP when trust proxy hop count is unsafe', async () => {
  const modulePath = require.resolve('../taskServer');
  const originalDataDir = process.env.DATA_DIR;
  const originalRateLimitMax = process.env.AUTH_RATE_LIMIT_MAX;
  const originalTrustProxy = process.env.TRUST_PROXY;
  const rateLimitDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-api-unsafe-hop-forward-limit-'));

  process.env.AUTH_RATE_LIMIT_MAX = '1';
  process.env.DATA_DIR = rateLimitDataDir;
  process.env.TRUST_PROXY = '999999999999999999999999';

  delete require.cache[modulePath];
  const rateLimitedApp = require('../taskServer');

  try {
    await request(rateLimitedApp)
      .post('/login')
      .set('X-Forwarded-For', '203.0.113.10, 198.51.100.20')
      .send({ email: 'missing-unsafe-hop-forward@example.com', password: 'password123' })
      .expect(401);

    await request(rateLimitedApp)
      .post('/login')
      .set('X-Forwarded-For', '198.51.100.30, 203.0.113.40')
      .send({ email: 'missing-unsafe-hop-forward-2@example.com', password: 'password123' })
      .expect(429);
  } finally {
    delete require.cache[modulePath];
    if (originalDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = originalDataDir;
    }
    if (originalRateLimitMax === undefined) {
      delete process.env.AUTH_RATE_LIMIT_MAX;
    } else {
      process.env.AUTH_RATE_LIMIT_MAX = originalRateLimitMax;
    }
    if (originalTrustProxy === undefined) {
      delete process.env.TRUST_PROXY;
    } else {
      process.env.TRUST_PROXY = originalTrustProxy;
    }
    fs.rmSync(rateLimitDataDir, { recursive: true, force: true });
  }
});

test('cors policy applies allowlist in production mode', async () => {
  const modulePath = require.resolve('../taskServer');
  const originalDataDir = process.env.DATA_DIR;
  const originalNodeEnv = process.env.NODE_ENV;
  const originalAllowedOrigins = process.env.ALLOWED_ORIGINS;

  process.env.NODE_ENV = 'production';
  process.env.ALLOWED_ORIGINS = ' https://allowed.example.com/ , not-an-origin';

  const corsDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-api-cors-'));
  process.env.DATA_DIR = corsDataDir;
  delete require.cache[modulePath];

  const corsApp = require('../taskServer');
  try {
    const allowed = await request(corsApp)
      .get('/health')
      .set('Origin', 'https://allowed.example.com')
      .expect(200);
    assert.equal(allowed.headers['access-control-allow-origin'], 'https://allowed.example.com');

    const normalizedAllowed = await request(corsApp)
      .get('/health')
      .set('Origin', 'HTTPS://ALLOWED.EXAMPLE.COM/')
      .expect(200);
    assert.equal(normalizedAllowed.headers['access-control-allow-origin'], 'https://allowed.example.com');

    const disallowed = await request(corsApp)
      .get('/health')
      .set('Origin', 'https://blocked.example.com')
      .expect(200);
    assert.equal(disallowed.headers['access-control-allow-origin'], undefined);

    const malformedOrigin = await request(corsApp)
      .get('/health')
      .set('Origin', 'not-an-origin')
      .expect(200);
    assert.equal(malformedOrigin.headers['access-control-allow-origin'], undefined);

    const pathOrigin = await request(corsApp)
      .get('/health')
      .set('Origin', 'https://allowed.example.com/path')
      .expect(200);
    assert.equal(pathOrigin.headers['access-control-allow-origin'], undefined);

    const preflight = await request(corsApp)
      .options('/login')
      .set('Origin', 'https://allowed.example.com')
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'Content-Type, Authorization')
      .expect(204);
    assert.equal(preflight.headers['access-control-allow-origin'], 'https://allowed.example.com');
    assert.equal(preflight.headers['access-control-max-age'], '300');
    assert.equal(preflight.headers['strict-transport-security'], 'max-age=63072000; includeSubDomains; preload');
    assert.equal(preflight.headers['vary'], 'Origin');

    const parseError = await request(corsApp)
      .post('/login')
      .set('Origin', 'https://allowed.example.com')
      .set('Content-Type', 'application/json')
      .send('{"email":')
      .expect(400);
    assert.equal(parseError.headers['access-control-allow-origin'], 'https://allowed.example.com');
    assert.equal(parseError.headers['cache-control'], 'no-store');
    assert.equal(parseError.body.error, 'Invalid JSON body.');
  } finally {
    delete require.cache[modulePath];
    if (originalDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = originalDataDir;
    }
    if (originalNodeEnv === undefined) {
      delete process.env.NODE_ENV;
    } else {
      process.env.NODE_ENV = originalNodeEnv;
    }
    if (originalAllowedOrigins === undefined) {
      delete process.env.ALLOWED_ORIGINS;
    } else {
      process.env.ALLOWED_ORIGINS = originalAllowedOrigins;
    }
    fs.rmSync(corsDataDir, { recursive: true, force: true });
  }
});

test('authenticated task flow supports priority, due dates, filters, and stats', async (t) => {
  const email = `demo-${Date.now()}@example.test`;

  await request(app)
    .post('/signup')
    .send({ name: 'Demo Tester', email, password: 'password123' })
    .expect(201);

  const login = await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);

  const auth = { Authorization: login.body.token };
  const bearerAuth = { Authorization: `Bearer ${login.body.token}` };
  const users = JSON.parse(readDataFile('users.json'));
  const savedUser = users.find(user => user.email === email);
  assert.match(savedUser.password, /^pbkdf2\$/);
  const sessions = JSON.parse(readDataFile('sessions.json'));
  assert.equal(sessions[login.body.token].userId, savedUser.id);
  assert.ok(sessions[login.body.token].expiresAt);

  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();

  await request(app)
    .post('/tasks')
    .set(auth)
    .send({
      title: 'Overdue launch task',
      description: 'This task should appear in the overdue filter.',
      completed: false,
      priority: 'high',
      dueDate: yesterday
    })
    .expect(201);

  await request(app)
    .post('/tasks')
    .set(auth)
    .send({
      title: 'Future low-priority task',
      description: 'This task should not appear as overdue.',
      completed: false,
      priority: 'low',
      dueDate: tomorrow
    })
    .expect(201);

  await request(app)
    .post('/tasks')
    .set(auth)
    .send({
      title: 'Completed task',
      description: 'This task should count as completed.',
      completed: true,
      priority: 'medium',
      dueDate: yesterday
    })
    .expect(201);

  const stats = await request(app).get('/tasks/stats').set(auth).expect(200);
  assert.equal(stats.body.total, 4);
  assert.equal(stats.body.active, 3);
  assert.equal(stats.body.completed, 1);
  assert.equal(stats.body.overdue, 1);
  assert.equal(stats.body.dueSoon, 1);
  assert.equal(stats.body.byPriority.high, 1);
  assert.equal(stats.body.focusTask.title, 'Overdue launch task');
  assert.equal(stats.body.focusTask.priority, 'high');

  await request(app).get('/tasks/stats').set(bearerAuth).expect(200);

  const overdue = await request(app)
    .get('/tasks?filter=overdue')
    .set(auth)
    .expect(200);
  assert.deepEqual(overdue.body.map(task => task.title), ['Overdue launch task']);

  const dueSoon = await request(app)
    .get('/tasks?filter=dueSoon')
    .set(auth)
    .expect(200);
  assert.deepEqual(dueSoon.body.map(task => task.title), ['Future low-priority task']);

  const newestFirst = await request(app)
    .get('/tasks?sort=createdAt')
    .set(auth)
    .expect(200);
  assert.equal(Array.isArray(newestFirst.body), true);

  const updatedFirst = await request(app)
    .get('/tasks?sort=updatedAt')
    .set(auth)
    .expect(200);
  assert.equal(Array.isArray(updatedFirst.body), true);

  const highPriority = await request(app)
    .get('/tasks?priority=high')
    .set(auth)
    .expect(200);
  assert.equal(highPriority.body.length, 1);
  assert.equal(highPriority.body[0].priority, 'high');

  await request(app)
    .get('/tasks?priority=urgent')
    .set(auth)
    .expect(400);

  await request(app)
    .get('/tasks?filter=waiting')
    .set(auth)
    .expect(400);

  await request(app)
    .get('/tasks?sort=random')
    .set(auth)
    .expect(400);

  await request(app)
    .get(`/tasks?search=${'x'.repeat(121)}`)
    .set(auth)
    .expect(400);

  await request(app)
    .get('/tasks/1abc')
    .set(auth)
    .expect(400);

  await request(app)
    .patch('/tasks/0/toggle')
    .set(auth)
    .expect(400);

  await request(app)
    .post('/tasks')
    .set(auth)
    .send({ title: 'x'.repeat(121), description: 'Too long.', completed: false })
    .expect(400);

  await request(app)
    .post('/tasks')
    .set(auth)
    .send({ title: 'Bad priority', description: 'Rejected.', completed: false, priority: 'urgent' })
    .expect(400);

  const originalTasks = readDataFile('tasks.json');
  t.mock.method(console, 'error', () => {});
  writeDataFile('tasks.json', '{');
  const recovered = await request(app).get('/tasks').set(auth).expect(200);
  assert.equal(Array.isArray(recovered.body), true);
  assert.equal(Array.isArray(JSON.parse(readDataFile('tasks.json'))), true);
  writeDataFile('tasks.json', originalTasks);

  const expiringSessions = JSON.parse(readDataFile('sessions.json'));
  expiringSessions[login.body.token].expiresAt = new Date(Date.now() - 1000).toISOString();
  writeDataFile('sessions.json', json(expiringSessions));
  await request(app).get('/tasks').set(auth).expect(401);
  const cleanedSessions = JSON.parse(readDataFile('sessions.json'));
  assert.equal(cleanedSessions[login.body.token], undefined);
});

test('auth input length limits are enforced', async () => {
  const baseEmail = 'a'.repeat(255) + '@example.test';
  const longEmail = `${baseEmail}@local.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'Long Email Tester', email: longEmail, password: 'password123' })
    .expect(400)
    .expect((res) => assert.equal(res.body.error, 'Email must be 254 characters or fewer.'));

  const longPassword = 'a'.repeat(513);
  const shortEmail = `long-pass-${Date.now()}@example.test`;
  const signup = await request(app)
    .post('/signup')
    .send({ name: 'Long Password Tester', email: shortEmail, password: 'password123' })
    .expect(201);

  await request(app)
    .post('/login')
    .send({ email: shortEmail, password: longPassword })
    .expect(400)
    .expect((res) => assert.equal(res.body.error, 'Password must be 512 characters or fewer.'));
});

test('non-string task query values are rejected', async () => {
  const email = `query-type-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'Query Type Tester', email, password: 'password123' })
    .expect(201);
  const login = await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);
  const auth = { Authorization: `Bearer ${login.body.token}` };

  await request(app)
    .get('/tasks?search%5Bx%5D=ab')
    .set(auth)
    .expect(400)
    .expect((res) => assert.equal(res.body.error, 'Search must be a string.'));

  await request(app)
    .get('/tasks?filter%5B0%5D=active')
    .set(auth)
    .expect(400)
    .expect((res) => assert.equal(res.body.error, 'Filter must be a string.'));

  await request(app)
    .get('/tasks?sort%5Bvalue%5D=createdAt')
    .set(auth)
    .expect(400)
    .expect((res) => assert.equal(res.body.error, 'Sort must be a string.'));

  await request(app)
    .get('/tasks?priority%5B0%5D=low')
    .set(auth)
    .expect(400)
    .expect((res) => assert.equal(res.body.error, 'Priority must be a string.'));
});

test('task search normalizes unsupported control characters', async () => {
  const email = `query-normalize-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'Query Normalize Tester', email, password: 'password123' })
    .expect(201);
  const login = await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);
  const auth = { Authorization: `Bearer ${login.body.token}` };

  await request(app)
    .post('/tasks')
    .set(auth)
    .send({
      title: 'Launch\u0000 plan',
      description: 'Review\u0007 notes.',
      completed: false,
      priority: 'medium'
    })
    .expect(201);

  const results = await request(app)
    .get('/tasks?search=Launch%00%20plan')
    .set(auth)
    .expect(200);

  assert.deepEqual(results.body.map((task) => task.title), ['Launch plan']);
});

test('malformed task payload fields return validation errors', async () => {
  const email = `task-shape-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'Task Shape Tester', email, password: 'password123' })
    .expect(201);
  const login = await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);
  const auth = { Authorization: `Bearer ${login.body.token}` };
  const tasks = await request(app).get('/tasks').set(auth).expect(200);
  const existingTaskId = tasks.body[0].id;

  await request(app)
    .post('/tasks')
    .set(auth)
    .set('Content-Type', 'application/json')
    .send('null')
    .expect(400)
    .expect((res) => assert.equal(res.body.error, 'Invalid JSON body.'));

  await request(app)
    .post('/tasks')
    .set(auth)
    .send({ title: ['bad'], description: 'Still a valid description.' })
    .expect(400)
    .expect((res) => assert.match(res.body.error, /Title is required\./));

  await request(app)
    .post('/tasks')
    .set(auth)
    .send({ title: 'Valid title', description: { text: 'bad' } })
    .expect(400)
    .expect((res) => assert.match(res.body.error, /Description is required\./));

  await request(app)
    .post('/tasks')
    .set(auth)
    .send({ title: '\u0000\u0007', description: 'Control-only titles should be rejected.' })
    .expect(400)
    .expect((res) => assert.match(res.body.error, /Title is required\./));

  const sanitizedTask = await request(app)
    .post('/tasks')
    .set(auth)
    .send({ title: 'Launch\u0000 plan', description: 'Review\u0007 notes.' })
    .expect(201);
  assert.equal(sanitizedTask.body.title, 'Launch plan');
  assert.equal(sanitizedTask.body.description, 'Review notes.');

  await request(app)
    .post('/tasks')
    .set(auth)
    .send({ title: 'Valid title', description: 'Valid description.', dueDate: 0 })
    .expect(400)
    .expect((res) => assert.match(res.body.error, /Invalid due date\./));

  await request(app)
    .post('/tasks')
    .set(auth)
    .send({ title: 'Array due date', description: 'Array dates should be rejected.', dueDate: [] })
    .expect(400)
    .expect((res) => assert.match(res.body.error, /Invalid due date\./));

  await request(app)
    .post('/tasks')
    .set(auth)
    .send({ title: 'Array priority', description: 'Array priorities should be rejected.', priority: [] })
    .expect(400)
    .expect((res) => assert.match(res.body.error, /Invalid priority\./));

  await request(app)
    .post('/tasks')
    .set(auth)
    .send({ title: 'Invalid calendar date', description: 'February 30 should not exist.', dueDate: '2024-02-30' })
    .expect(400)
    .expect((res) => assert.match(res.body.error, /Invalid due date\./));

  await request(app)
    .post('/tasks')
    .set(auth)
    .send({ title: 'Invalid calendar datetime', description: 'February 30 should not exist with time either.', dueDate: '2024-02-30T10:00:00.000Z' })
    .expect(400)
    .expect((res) => assert.match(res.body.error, /Invalid due date\./));

  await request(app)
    .post('/tasks')
    .set(auth)
    .send({ title: 'Invalid datetime hour', description: 'Hour 24 should not roll over to the next day.', dueDate: '2024-02-29T24:00:00.000Z' })
    .expect(400)
    .expect((res) => assert.match(res.body.error, /Invalid due date\./));

  await request(app)
    .post('/tasks')
    .set(auth)
    .send({ title: 'Invalid timezone offset', description: 'Timezone offsets must use valid hour and minute ranges.', dueDate: '2024-02-29T10:00:00.000+24:00' })
    .expect(400)
    .expect((res) => assert.match(res.body.error, /Invalid due date\./));

  await request(app)
    .post('/tasks')
    .set(auth)
    .send({ title: 'Out of range timezone offset', description: 'Timezone offsets beyond 14 hours should be rejected.', dueDate: '2024-02-29T10:00:00.000+14:01' })
    .expect(400)
    .expect((res) => assert.match(res.body.error, /Invalid due date\./));

  await request(app)
    .post('/tasks')
    .set(auth)
    .send({ title: 'Ambiguous date', description: 'Ambiguous date strings should not be accepted.', dueDate: 'March 1, 2024' })
    .expect(400)
    .expect((res) => assert.match(res.body.error, /Invalid due date\./));

  const leapDay = await request(app)
    .post('/tasks')
    .set(auth)
    .send({ title: 'Valid leap day', description: 'Leap day should be accepted.', dueDate: '2024-02-29' })
    .expect(201);
  assert.equal(leapDay.body.dueDate, '2024-02-29');

  const isoDateTime = await request(app)
    .post('/tasks')
    .set(auth)
    .send({ title: 'Valid ISO datetime', description: 'ISO datetime should be normalized.', dueDate: '2024-02-29T10:00:00.000Z' })
    .expect(201);
  assert.equal(isoDateTime.body.dueDate, '2024-02-29T10:00:00.000Z');

  const offsetDateTime = await request(app)
    .post('/tasks')
    .set(auth)
    .send({ title: 'Valid offset datetime', description: 'ISO datetime offsets should be normalized.', dueDate: '2024-02-29T10:00+09:00' })
    .expect(201);
  assert.equal(offsetDateTime.body.dueDate, '2024-02-29T01:00:00.000Z');

  const maxOffsetDateTime = await request(app)
    .post('/tasks')
    .set(auth)
    .send({ title: 'Valid max offset datetime', description: 'A 14 hour offset is the accepted upper bound.', dueDate: '2024-02-29T10:00+14:00' })
    .expect(201);
  assert.equal(maxOffsetDateTime.body.dueDate, '2024-02-28T20:00:00.000Z');

  await request(app)
    .put(`/tasks/${existingTaskId}`)
    .set(auth)
    .send([])
    .expect(400)
    .expect((res) => assert.match(res.body.error, /Task payload must be an object\./));
});

test('wrong-shaped storage files are corrected on read', async () => {
  const usersFile = path.join(dataDir, 'users.json');
  const tasksFile = path.join(dataDir, 'tasks.json');
  const sessionsFile = path.join(dataDir, 'sessions.json');
  const email = `shape-${Date.now()}@example.test`;
  const password = 'password123';

  fs.writeFileSync(usersFile, JSON.stringify({ type: 'wrong', version: 1 }, null, 2));
  fs.writeFileSync(tasksFile, JSON.stringify({ not: 'array' }, null, 2));
  fs.writeFileSync(sessionsFile, JSON.stringify([], null, 2));

  await request(app)
    .post('/signup')
    .send({ name: 'Shape Tester', email, password })
    .expect(201);

  const users = JSON.parse(fs.readFileSync(usersFile, 'utf8'));
  assert.equal(Array.isArray(users), true);
  assert.equal(users.some((user) => user.email === email), true);

  const tasks = JSON.parse(fs.readFileSync(tasksFile, 'utf8'));
  assert.equal(Array.isArray(tasks), true);

  const login = await request(app)
    .post('/login')
    .send({ email, password })
    .expect(200);

  await request(app)
    .get('/tasks')
    .set({ Authorization: `Bearer ${login.body.token}` })
    .expect(200);

  const sessions = JSON.parse(fs.readFileSync(sessionsFile, 'utf8'));
  assert.equal(Array.isArray(sessions), false);
  assert.equal(typeof sessions, 'object');
});

test('toggle endpoint not-found message is consistent', async () => {
  const email = `toggle-missing-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'Toggle Missing', email, password: 'password123' })
    .expect(201);
  const login = await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);
  const auth = { Authorization: `Bearer ${login.body.token}` };

  const response = await request(app).patch('/tasks/9999/toggle').set(auth).expect(404);
  assert.equal(response.body.error, 'Record not found.');
});

test('record-not-found errors are consistent across task routes', async () => {
  const email = `not-found-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'Not Found Tester', email, password: 'password123' })
    .expect(201);
  const login = await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);
  const auth = { Authorization: `Bearer ${login.body.token}` };

  const getMissing = await request(app).get('/tasks/9999').set(auth).expect(404);
  assert.equal(getMissing.body.error, 'Record not found.');

  const putMissing = await request(app)
    .put('/tasks/9999')
    .set(auth)
    .send({ title: 'Nope', description: 'Missing task.', completed: false })
    .expect(404);
  assert.equal(putMissing.body.error, 'Record not found.');

  const deleteMissing = await request(app).delete('/tasks/9999').set(auth).expect(404);
  assert.equal(deleteMissing.body.error, 'Record not found.');
});

test('demo login creates a ready-to-present workspace', async () => {
  const expectedDueDatesBefore = [-2, -1, 1, 3].map((days) => localDateOnlyFromToday(days)).sort();
  const login = await request(app).post('/demo-login').expect(200);
  const expectedDueDatesAfter = [-2, -1, 1, 3].map((days) => localDateOnlyFromToday(days)).sort();
  assert.equal(login.body.email, 'demo@local.test');

  const auth = { Authorization: login.body.token };
  const tasks = await request(app).get('/tasks?sort=priority').set(auth).expect(200);
  assert.ok(tasks.body.length >= 4);
  assert.ok(tasks.body.some(task => task.priority === 'high'));
  const dueDates = tasks.body
    .map((task) => task.dueDate)
    .filter(Boolean)
    .sort();
  assert.equal(
    [expectedDueDatesBefore, expectedDueDatesAfter].some((expected) => expected.every((dueDate) => dueDates.includes(dueDate))),
    true
  );

  const stats = await request(app).get('/tasks/stats').set(auth).expect(200);
  assert.ok(stats.body.total >= 4);
  assert.ok(stats.body.overdue >= 1);
});

test('demo login can be disabled for production-like environments', async () => {
  const originalEnableDemo = process.env.ENABLE_DEMO;
  const modulePath = require.resolve('../taskServer');
  const originalDataDir = process.env.DATA_DIR;
  const disabledValues = ['FALSE', 'definitely-not-a-boolean'];

  try {
    for (const value of disabledValues) {
      const disabledDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-api-disabled-'));
      try {
        process.env.ENABLE_DEMO = value;
        process.env.DATA_DIR = disabledDataDir;
        delete require.cache[modulePath];

        const disabledDemoApp = require('../taskServer');
        await request(disabledDemoApp).post('/demo-login').expect(404);
      } finally {
        delete require.cache[modulePath];
        fs.rmSync(disabledDataDir, { recursive: true, force: true });
      }
    }
  } finally {
    delete require.cache[modulePath];
    if (originalDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = originalDataDir;
    }
    if (originalEnableDemo === undefined) {
      delete process.env.ENABLE_DEMO;
    } else {
      process.env.ENABLE_DEMO = originalEnableDemo;
    }
  }
});

test('security headers are consistently applied', async () => {
  const res = await request(app).get('/health').expect(200);
  assert.equal(res.headers['x-powered-by'], undefined);
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['x-frame-options'], 'DENY');
  assert.equal(res.headers['referrer-policy'], 'no-referrer');
  assert.equal(res.headers['cross-origin-opener-policy'], 'same-origin');
  assert.equal(res.headers['cross-origin-resource-policy'], 'same-origin');
  assert.equal(res.headers['x-permitted-cross-domain-policies'], 'none');
  assert.equal(res.headers['vary'], 'Origin');
  assert.equal(res.headers['permissions-policy'], 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
  assert.equal(res.headers['strict-transport-security'], undefined);
  assert.equal(
    res.headers['content-security-policy'],
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'self'; form-action 'self'; object-src 'none'; frame-ancestors 'none';"
  );
});

test('signup rolls back user record when default task seeding fails', async (t) => {
  const email = `rollback-${Date.now()}@example.test`;
  const password = 'password123';
  const errorSpy = t.mock.method(console, 'error', () => {});
  const originalWriteFileSync = fs.writeFileSync;
  const mockedWriteFileSync = test.mock.method(fs, 'writeFileSync', (filePath, data, options) => {
    const target = String(filePath);
    if (target.includes(path.join(dataDir, 'tasks.json.'))) {
      throw new Error('Simulated task seed write failure.');
    }
    return originalWriteFileSync.call(fs, filePath, data, options);
  });

  try {
    const response = await request(app)
      .post('/signup')
      .send({
        name: 'Rollback Tester',
        email,
        password
      })
      .expect(500);

    assert.equal(response.body.error, 'Failed to create default tasks.');

    const users = JSON.parse(readDataFile('users.json'));
    const found = users.find((user) => user.email === email);
    assert.equal(found, undefined);
    assert.ok(Array.isArray(users));
  } finally {
    if (typeof mockedWriteFileSync.restore === 'function') {
      mockedWriteFileSync.restore();
    } else if (mockedWriteFileSync.mock?.restore) {
      mockedWriteFileSync.mock.restore();
    }
    if (typeof errorSpy.restore === 'function') {
      errorSpy.restore();
    } else if (errorSpy.mock?.restore) {
      errorSpy.mock.restore();
    }
  }
});

test('signup rolls back user record when default task storage recovery fails', async (t) => {
  const email = `rollback-read-${Date.now()}@example.test`;
  const password = 'password123';
  const tasksFile = path.join(dataDir, 'tasks.json');
  fs.writeFileSync(tasksFile, '{');

  const errorSpy = t.mock.method(console, 'error', () => {});
  const originalWriteFileSync = fs.writeFileSync;
  const mockedWriteFileSync = test.mock.method(fs, 'writeFileSync', (filePath, data, options) => {
    const target = String(filePath);
    if (target.includes(`${tasksFile}.`)) {
      throw new Error('Simulated task storage recovery failure.');
    }
    return originalWriteFileSync.call(fs, filePath, data, options);
  });

  try {
    const response = await request(app)
      .post('/signup')
      .send({
        name: 'Rollback Read Tester',
        email,
        password
      })
      .expect(500);

    assert.equal(response.body.error, 'Failed to create default tasks.');

    const users = JSON.parse(readDataFile('users.json'));
    const found = users.find((user) => user.email === email);
    assert.equal(found, undefined);
    assert.ok(Array.isArray(users));
  } finally {
    if (typeof mockedWriteFileSync.restore === 'function') {
      mockedWriteFileSync.restore();
    } else if (mockedWriteFileSync.mock?.restore) {
      mockedWriteFileSync.mock.restore();
    }
    if (typeof errorSpy.restore === 'function') {
      errorSpy.restore();
    } else if (errorSpy.mock?.restore) {
      errorSpy.mock.restore();
    }
    fs.writeFileSync(tasksFile, '[]');
  }
});
