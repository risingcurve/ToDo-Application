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

test('health endpoint responds without authentication', async () => {
  const res = await request(app).get('/health').expect(200);
  assert.equal(res.body.status, 'ok');
  assert.equal(res.headers['x-powered-by'], undefined);
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
});

test('invalid JSON and weak signup input return clear errors', async () => {
  await request(app)
    .post('/login')
    .set('Content-Type', 'application/json')
    .send('{"email":')
    .expect(400);

  await request(app)
    .post('/signup')
    .send({ name: 'Demo Tester', email: 'not-an-email', password: 'password123' })
    .expect(400);

  await request(app)
    .post('/signup')
    .send({ name: 'Demo Tester', email: 'short-password@example.test', password: 'short' })
    .expect(400);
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
  const corrupted = await request(app).get('/tasks').set(auth).expect(500);
  assert.equal(corrupted.body.error, 'Stored data is unavailable. Check the local JSON files.');
  writeDataFile('tasks.json', originalTasks);

  const expiringSessions = JSON.parse(readDataFile('sessions.json'));
  expiringSessions[login.body.token].expiresAt = new Date(Date.now() - 1000).toISOString();
  writeDataFile('sessions.json', json(expiringSessions));
  await request(app).get('/tasks').set(auth).expect(401);
  const cleanedSessions = JSON.parse(readDataFile('sessions.json'));
  assert.equal(cleanedSessions[login.body.token], undefined);
});

test('demo login creates a ready-to-present workspace', async () => {
  const login = await request(app).post('/demo-login').expect(200);
  assert.equal(login.body.email, 'demo@local.test');

  const auth = { Authorization: login.body.token };
  const tasks = await request(app).get('/tasks?sort=priority').set(auth).expect(200);
  assert.ok(tasks.body.length >= 4);
  assert.ok(tasks.body.some(task => task.priority === 'high'));

  const stats = await request(app).get('/tasks/stats').set(auth).expect(200);
  assert.ok(stats.body.total >= 4);
  assert.ok(stats.body.overdue >= 1);
});

test('demo login can be disabled for production-like environments', async () => {
  const originalEnableDemo = process.env.ENABLE_DEMO;
  process.env.ENABLE_DEMO = 'false';
  const modulePath = require.resolve('../taskServer');
  delete require.cache[modulePath];

  const disabledDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-api-disabled-'));
  const originalDataDir = process.env.DATA_DIR;
  process.env.DATA_DIR = disabledDataDir;

  const disabledDemoApp = require('../taskServer');
  await request(disabledDemoApp).post('/demo-login').expect(404);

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
  fs.rmSync(disabledDataDir, { recursive: true, force: true });
});
