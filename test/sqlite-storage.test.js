const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const request = require('supertest');
const Database = require('better-sqlite3');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-api-sqlite-'));
const sqlitePath = path.join(dataDir, 'app.sqlite');

process.env.DATA_DIR = dataDir;
process.env.SQLITE_PATH = sqlitePath;
process.env.STORAGE_DRIVER = 'sqlite';
process.env.AUTH_RATE_LIMIT_MAX = '200';

const app = require('../taskServer');

test.after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('sqlite storage driver supports the authenticated task flow', async () => {
  assert.equal(app.get('storage driver'), 'sqlite');

  const email = `sqlite-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'SQLite Tester', email, password: 'password123' })
    .expect(201);

  const login = await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);
  const auth = { Authorization: `Bearer ${login.body.token}` };

  const created = await request(app)
    .post('/tasks')
    .set(auth)
    .send({
      title: 'SQLite-backed task',
      description: 'This record should be stored through the SQLite adapter.',
      completed: false,
      priority: 'high',
      dueDate: '2026-05-13'
    })
    .expect(201);

  assert.equal(created.body.title, 'SQLite-backed task');
  assert.equal(created.body.priority, 'high');

  const tasks = await request(app)
    .get('/tasks?priority=high')
    .set(auth)
    .expect(200);
  assert.deepEqual(tasks.body.map((task) => task.title), ['SQLite-backed task']);

  const stats = await request(app)
    .get('/tasks/stats')
    .set(auth)
    .expect(200);
  assert.equal(stats.body.total, 2);
  assert.equal(stats.body.byPriority.high, 1);

  assert.equal(fs.existsSync(sqlitePath), true);
  assert.equal(fs.existsSync(path.join(dataDir, 'users.json')), false);
  assert.equal(fs.existsSync(path.join(dataDir, 'tasks.json')), false);
  assert.equal(fs.existsSync(path.join(dataDir, 'sessions.json')), false);

  const db = new Database(sqlitePath, { readonly: true });
  try {
    const tables = db.prepare(`
      SELECT name
      FROM sqlite_schema
      WHERE type = 'table'
      ORDER BY name
    `).all().map((row) => row.name);
    assert.equal(tables.includes('storage_documents'), false);
    assert.equal(tables.includes('users'), true);
    assert.equal(tables.includes('tasks'), true);
    assert.equal(tables.includes('sessions'), true);

    const savedUser = db.prepare('SELECT id, email FROM users WHERE email = ?').get(email);
    assert.equal(savedUser.email, email);

    const savedTask = db.prepare('SELECT user_id, title, priority FROM tasks WHERE title = ?').get('SQLite-backed task');
    assert.equal(savedTask.user_id, savedUser.id);
    assert.equal(savedTask.priority, 'high');

    const savedSession = db.prepare('SELECT user_id FROM sessions WHERE token = ?').get(login.body.token);
    assert.equal(savedSession.user_id, savedUser.id);
  } finally {
    db.close();
  }
});
