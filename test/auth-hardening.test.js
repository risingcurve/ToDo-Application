const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const request = require('supertest');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-api-hardening-'));
process.env.DATA_DIR = dataDir;
process.env.AUTH_RATE_LIMIT_MAX = '200';

const app = require('../taskServer');

test.after(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function readJsonFile(fileName) {
  return JSON.parse(fs.readFileSync(path.join(dataDir, fileName), 'utf8'));
}

function writeJsonFile(fileName, content) {
  fs.writeFileSync(path.join(dataDir, fileName), JSON.stringify(content, null, 2));
}

test('hardening checks: malformed auth tokens and idempotent logout', async () => {
  const email = `hardening-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'Hardening Tester', email, password: 'password123' })
    .expect(201);
  const login = await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);

  await request(app)
    .get('/tasks')
    .set('Authorization', 'bad-token')
    .expect(401);

  const malformedWithBearer = await request(app)
    .get('/tasks')
    .set('Authorization', 'Bearer NotAHexToken')
    .expect(401);
  assert.equal(malformedWithBearer.body.error, 'Unauthorized');

  const upperTokenAuth = {
    Authorization: `Bearer ${login.body.token.toUpperCase()}`
  };
  const upperTokenTasks = await request(app)
    .get('/tasks')
    .set(upperTokenAuth)
    .expect(200);
  assert.equal(Array.isArray(upperTokenTasks.body), true);

  const noAuthLogout = await request(app)
    .post('/logout')
    .expect(200);
  assert.equal(noAuthLogout.body.message, 'Logged out.');

  const authHeader = { Authorization: `Bearer ${login.body.token}` };
  await request(app)
    .post('/tasks')
    .set(authHeader)
    .send({
      title: 'Soon task',
      description: 'Should appear in dueSoon alias queries.',
      completed: false,
      dueDate: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      priority: 'high'
    })
    .expect(201);

  const aliasResponse = await request(app)
    .get('/tasks?filter=due soOn')
    .set(authHeader)
    .expect(200);

  assert.deepEqual(
    aliasResponse.body.map(task => task.title),
    ['Soon task']
  );

  await request(app)
    .get(`/tasks?sort=${'a'.repeat(101)}`)
    .set(authHeader)
    .expect(400);

  await request(app)
    .get(`/tasks?filter=${'a'.repeat(101)}`)
    .set(authHeader)
    .expect(400);

  await request(app)
    .get(`/tasks?priority=${'a'.repeat(101)}`)
    .set(authHeader)
    .expect(400);
});

test('cache-control is set for sensitive endpoints', async () => {
  const email = `cache-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'Cache Tester', email, password: 'password123' })
    .expect(201);
  const login = await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);

  const authHeader = { Authorization: `Bearer ${login.body.token}` };
  const stats = await request(app)
    .get('/tasks/stats')
    .set(authHeader)
    .expect(200);
  assert.equal(stats.headers['cache-control'], 'no-store');
});

test('logout self-heals corrupted session storage', async () => {
  const email = `logout-heal-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'Logout Heal Tester', email, password: 'password123' })
    .expect(201);
  const login = await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);
  const authHeader = { Authorization: `Bearer ${login.body.token}` };

  fs.writeFileSync(path.join(dataDir, 'sessions.json'), '{');

  const logout = await request(app)
    .post('/logout')
    .set(authHeader)
    .expect(200);
  assert.equal(logout.body.message, 'Logged out.');
  assert.deepEqual(readJsonFile('sessions.json'), {});

  await request(app)
    .get('/tasks')
    .set(authHeader)
    .expect(401);
});

test('logout skips session writes for unknown valid tokens', async (t) => {
  const email = `logout-miss-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'Logout Miss Tester', email, password: 'password123' })
    .expect(201);
  await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);

  const sessionsFile = path.join(dataDir, 'sessions.json');
  let sessionWriteCount = 0;
  const originalWriteFileSync = fs.writeFileSync;
  const writeSpy = t.mock.method(fs, 'writeFileSync', (filePath, data, options) => {
    if (String(filePath).includes(`${sessionsFile}.`)) {
      sessionWriteCount += 1;
    }
    return originalWriteFileSync.call(fs, filePath, data, options);
  });

  try {
    for (let index = 0; index < 32; index += 1) {
      const token = index.toString(16).padStart(64, '0');
      const response = await request(app)
        .post('/logout')
        .set({ Authorization: `Bearer ${token}` })
        .expect(200);
      assert.equal(response.body.message, 'Logged out.');
    }
    assert.equal(sessionWriteCount, 0);
  } finally {
    if (typeof writeSpy.restore === 'function') {
      writeSpy.restore();
    } else if (writeSpy.mock?.restore) {
      writeSpy.mock.restore();
    }
  }
});

test('login prunes older sessions for the same user', async () => {
  const modulePath = require.resolve('../taskServer');
  const originalDataDir = process.env.DATA_DIR;
  const originalRateLimitMax = process.env.AUTH_RATE_LIMIT_MAX;
  const sessionDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-api-session-prune-'));
  const email = `session-prune-${Date.now()}@example.test`;

  process.env.DATA_DIR = sessionDataDir;
  process.env.AUTH_RATE_LIMIT_MAX = '50';
  delete require.cache[modulePath];
  const sessionApp = require('../taskServer');

  try {
    await request(sessionApp)
      .post('/signup')
      .send({ name: 'Session Prune Tester', email, password: 'password123' })
      .expect(201);

    const tokens = [];
    for (let index = 0; index < 12; index += 1) {
      const login = await request(sessionApp)
        .post('/login')
        .send({ email, password: 'password123' })
        .expect(200);
      tokens.push(login.body.token);
    }

    const users = JSON.parse(fs.readFileSync(path.join(sessionDataDir, 'users.json'), 'utf8'));
    const user = users.find((record) => record.email === email);
    const sessions = JSON.parse(fs.readFileSync(path.join(sessionDataDir, 'sessions.json'), 'utf8'));
    const userTokens = Object.entries(sessions)
      .filter(([, session]) => session.userId === user.id)
      .map(([token]) => token);

    assert.equal(userTokens.length, 10);
    assert.equal(userTokens.includes(tokens[0]), false);
    assert.equal(userTokens.includes(tokens[1]), false);
    assert.equal(userTokens.includes(tokens.at(-1)), true);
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
    fs.rmSync(sessionDataDir, { recursive: true, force: true });
  }
});

test('login stores expired cleanup and new session in one write', async (t) => {
  const modulePath = require.resolve('../taskServer');
  const originalDataDir = process.env.DATA_DIR;
  const originalRateLimitMax = process.env.AUTH_RATE_LIMIT_MAX;
  const sessionDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-api-session-single-write-'));
  const email = `session-single-write-${Date.now()}@example.test`;

  process.env.DATA_DIR = sessionDataDir;
  process.env.AUTH_RATE_LIMIT_MAX = '50';
  delete require.cache[modulePath];
  const sessionApp = require('../taskServer');

  let writeSpy;
  try {
    await request(sessionApp)
      .post('/signup')
      .send({ name: 'Session Single Write Tester', email, password: 'password123' })
      .expect(201);

    const firstLogin = await request(sessionApp)
      .post('/login')
      .send({ email, password: 'password123' })
      .expect(200);

    const sessionsFile = path.join(sessionDataDir, 'sessions.json');
    const sessions = JSON.parse(fs.readFileSync(sessionsFile, 'utf8'));
    const expiredToken = 'e'.repeat(64);
    sessions[expiredToken] = {
      userId: sessions[firstLogin.body.token].userId,
      createdAt: new Date(Date.now() - 120_000).toISOString(),
      expiresAt: new Date(Date.now() - 60_000).toISOString()
    };
    fs.writeFileSync(sessionsFile, JSON.stringify(sessions, null, 2));

    let sessionWriteCount = 0;
    const originalWriteFileSync = fs.writeFileSync;
    writeSpy = t.mock.method(fs, 'writeFileSync', (filePath, data, options) => {
      if (String(filePath).includes(`${sessionsFile}.`)) {
        sessionWriteCount += 1;
      }
      return originalWriteFileSync.call(fs, filePath, data, options);
    });

    const secondLogin = await request(sessionApp)
      .post('/login')
      .send({ email, password: 'password123' })
      .expect(200);

    assert.equal(sessionWriteCount, 1);
    const cleanedSessions = JSON.parse(fs.readFileSync(sessionsFile, 'utf8'));
    assert.equal(cleanedSessions[expiredToken], undefined);
    assert.equal(typeof cleanedSessions[secondLogin.body.token], 'object');
  } finally {
    if (writeSpy && typeof writeSpy.restore === 'function') {
      writeSpy.restore();
    } else if (writeSpy?.mock?.restore) {
      writeSpy.mock.restore();
    }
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
    fs.rmSync(sessionDataDir, { recursive: true, force: true });
  }
});

test('login prunes sessions for missing users when issuing a new session', async () => {
  const email = `session-missing-user-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'Session Missing User Tester', email, password: 'password123' })
    .expect(201);
  const firstLogin = await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);

  const orphanedToken = 'a'.repeat(64);
  const sessions = readJsonFile('sessions.json');
  sessions[orphanedToken] = {
    userId: 999999,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString()
  };
  writeJsonFile('sessions.json', sessions);

  const secondLogin = await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);

  const cleanedSessions = readJsonFile('sessions.json');
  assert.equal(cleanedSessions[orphanedToken], undefined);
  assert.equal(typeof cleanedSessions[firstLogin.body.token], 'object');
  assert.equal(typeof cleanedSessions[secondLogin.body.token], 'object');
});

test('login fails cleanly when session token generation keeps colliding', async (t) => {
  const email = `session-token-collision-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'Session Token Collision Tester', email, password: 'password123' })
    .expect(201);

  const user = readJsonFile('users.json').find((record) => record.email === email);
  const collisionToken = 'f'.repeat(64);
  writeJsonFile('sessions.json', {
    [collisionToken]: {
      userId: user.id,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString()
    }
  });

  const originalRandomBytes = crypto.randomBytes;
  const randomBytesSpy = t.mock.method(crypto, 'randomBytes', (size) => {
    if (size === 32) return Buffer.from(collisionToken, 'hex');
    return originalRandomBytes.call(crypto, size);
  });

  try {
    const response = await request(app)
      .post('/login')
      .send({ email, password: 'password123' })
      .expect(500);
    assert.equal(response.body.error, 'Failed to create session.');

    const sessions = readJsonFile('sessions.json');
    assert.deepEqual(Object.keys(sessions), [collisionToken]);
  } finally {
    if (typeof randomBytesSpy.restore === 'function') {
      randomBytesSpy.restore();
    } else if (randomBytesSpy.mock?.restore) {
      randomBytesSpy.mock.restore();
    }
  }
});

test('auth validation rejects non-string credential fields', async () => {
  await request(app)
    .post('/signup')
    .send({ name: ['bad'], email: 123, password: { value: 'pass' } })
    .expect(400);

  await request(app)
    .post('/login')
    .send({ email: ['bad'], password: 123 })
    .expect(400);

  const controlEmail = `bad\u0000-email-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'Bad Email Tester', email: controlEmail, password: 'password123' })
    .expect(400)
    .expect((res) => assert.equal(res.body.error, 'Valid email required.'));

  await request(app)
    .post('/login')
    .send({ email: controlEmail, password: 'password123' })
    .expect(400)
    .expect((res) => assert.equal(res.body.error, 'Valid email required.'));
});

test('login rejects short passwords before hash verification', async (t) => {
  const email = `short-login-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'Short Login Tester', email, password: 'password123' })
    .expect(201);

  const pbkdf2Spy = t.mock.method(crypto, 'pbkdf2Sync', () => {
    throw new Error('Short passwords should not trigger PBKDF2 verification.');
  });

  try {
    const response = await request(app)
      .post('/login')
      .send({ email, password: 'short' })
      .expect(400);
    assert.equal(response.body.error, 'Password must be at least 8 characters.');
  } finally {
    if (typeof pbkdf2Spy.restore === 'function') {
      pbkdf2Spy.restore();
    } else if (pbkdf2Spy.mock?.restore) {
      pbkdf2Spy.mock.restore();
    }
  }
});

test('signup strips unsupported control characters from display names', async () => {
  const email = `control-name-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'Control\u0000 User\u0007', email, password: 'password123' })
    .expect(201);

  const login = await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);
  assert.equal(login.body.name, 'Control User');

  const users = readJsonFile('users.json');
  const user = users.find((record) => record.email === email);
  assert.equal(user.name, 'Control User');
});

test('auth endpoints reject missing or non-object request bodies', async () => {
  const missingLoginBody = await request(app)
    .post('/login')
    .expect(400);
  assert.equal(missingLoginBody.body.error, 'Email and password required.');

  const textLoginBody = await request(app)
    .post('/login')
    .set('Content-Type', 'text/plain')
    .send('email=text@example.test&password=password123')
    .expect(400);
  assert.equal(textLoginBody.body.error, 'Email and password required.');

  const missingSignupBody = await request(app)
    .post('/signup')
    .expect(400);
  assert.equal(missingSignupBody.body.error, 'Name, email, and password required.');

  const textSignupBody = await request(app)
    .post('/signup')
    .set('Content-Type', 'text/plain')
    .send('name=Text&email=text@example.test&password=password123')
    .expect(400);
  assert.equal(textSignupBody.body.error, 'Name, email, and password required.');
});

test('auth handles legacy mixed-case stored email addresses', async () => {
  const email = `mixed-case-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'Mixed Case Tester', email, password: 'password123' })
    .expect(201);

  const users = readJsonFile('users.json');
  const userIndex = users.findIndex((record) => record && record.email === email);
  users[userIndex].email = ` ${email.toUpperCase()} `;
  writeJsonFile('users.json', users);

  await request(app)
    .post('/signup')
    .send({ name: 'Duplicate Mixed Case Tester', email, password: 'password123' })
    .expect(409);

  const login = await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);
  assert.equal(login.body.email, email);

  const normalizedUsers = readJsonFile('users.json');
  assert.equal(normalizedUsers[userIndex].email, email);
});

test('login normalizes malformed legacy display names', async () => {
  const email = `legacy-name-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'Legacy Name Tester', email, password: 'password123' })
    .expect(201);

  const users = readJsonFile('users.json');
  const userIndex = users.findIndex((record) => record && record.email === email);
  users[userIndex].name = ['not', 'a', 'name'];
  writeJsonFile('users.json', users);

  const login = await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);
  assert.equal(login.body.name, 'User');

  const normalizedUsers = readJsonFile('users.json');
  assert.equal(normalizedUsers[userIndex].name, 'User');
});

test('login normalizes numeric string user ids before creating sessions', async () => {
  const email = `string-user-id-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'String User ID Tester', email, password: 'password123' })
    .expect(201);

  const users = readJsonFile('users.json');
  const userIndex = users.findIndex((record) => record && record.email === email);
  users[userIndex].id = String(users[userIndex].id);
  writeJsonFile('users.json', users);

  const login = await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);

  const normalizedUsers = readJsonFile('users.json');
  assert.equal(normalizedUsers[userIndex].id, Number(users[userIndex].id));

  const sessions = readJsonFile('sessions.json');
  assert.equal(sessions[login.body.token].userId, normalizedUsers[userIndex].id);
});

test('login rejects users with malformed ids before issuing sessions', async () => {
  const email = `bad-user-id-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'Bad User ID Tester', email, password: 'password123' })
    .expect(201);

  const users = readJsonFile('users.json');
  const userIndex = users.findIndex((record) => record && record.email === email);
  users[userIndex].id = 'not-a-valid-id';
  writeJsonFile('users.json', users);

  const response = await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(500);
  assert.equal(response.body.error, 'Failed to create session.');

  const sessions = readJsonFile('sessions.json');
  assert.equal(Object.values(sessions).some((session) => session?.userId === 'not-a-valid-id'), false);
});

test('storage writes use owner-only file permissions where supported', async () => {
  const email = `file-mode-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'File Mode Tester', email, password: 'password123' })
    .expect(201);
  await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);

  if (process.platform === 'win32') return;

  ['users.json', 'tasks.json', 'sessions.json'].forEach((fileName) => {
    const mode = fs.statSync(path.join(dataDir, fileName)).mode & 0o777;
    assert.equal(mode, 0o600);
  });
});

test('existing storage directory permissions are tightened where supported', async () => {
  if (process.platform === 'win32') return;

  const modulePath = require.resolve('../taskServer');
  const originalDataDir = process.env.DATA_DIR;
  const looseDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'task-api-loose-mode-'));
  fs.chmodSync(looseDataDir, 0o777);
  process.env.DATA_DIR = looseDataDir;
  delete require.cache[modulePath];
  const permissionApp = require('../taskServer');

  try {
    await request(permissionApp)
      .post('/signup')
      .send({ name: 'Directory Mode Tester', email: `dir-mode-${Date.now()}@example.test`, password: 'password123' })
      .expect(201);

    const mode = fs.statSync(looseDataDir).mode & 0o777;
    assert.equal(mode, 0o700);
  } finally {
    delete require.cache[modulePath];
    if (originalDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = originalDataDir;
    }
    fs.rmSync(looseDataDir, { recursive: true, force: true });
  }
});

test('storage path configured as a file fails with a clear write error', async (t) => {
  const modulePath = require.resolve('../taskServer');
  const originalDataDir = process.env.DATA_DIR;
  const invalidDataDirParent = fs.mkdtempSync(path.join(os.tmpdir(), 'task-api-file-data-dir-'));
  const invalidDataDir = path.join(invalidDataDirParent, 'data-file');
  fs.writeFileSync(invalidDataDir, 'not a directory');
  process.env.DATA_DIR = invalidDataDir;
  delete require.cache[modulePath];
  const invalidStorageApp = require('../taskServer');
  const errorSpy = t.mock.method(console, 'error', () => {});

  try {
    const response = await request(invalidStorageApp)
      .post('/signup')
      .send({ name: 'Invalid Storage Tester', email: `invalid-storage-${Date.now()}@example.test`, password: 'password123' })
      .expect(500);

    assert.equal(response.body.error, 'Failed to write users file.');
  } finally {
    delete require.cache[modulePath];
    if (originalDataDir === undefined) {
      delete process.env.DATA_DIR;
    } else {
      process.env.DATA_DIR = originalDataDir;
    }
    if (typeof errorSpy.restore === 'function') {
      errorSpy.restore();
    } else if (errorSpy.mock?.restore) {
      errorSpy.mock.restore();
    }
    fs.rmSync(invalidDataDirParent, { recursive: true, force: true });
  }
});

test('failed atomic storage writes remove temporary JSON files', async (t) => {
  const email = `temp-cleanup-${Date.now()}@example.test`;
  const originalRenameSync = fs.renameSync;
  const renameSpy = t.mock.method(fs, 'renameSync', (fromPath, toPath) => {
    if (String(toPath).endsWith('users.json')) {
      throw new Error('Simulated rename failure.');
    }
    return originalRenameSync.call(fs, fromPath, toPath);
  });
  const errorSpy = t.mock.method(console, 'error', () => {});

  try {
    const response = await request(app)
      .post('/signup')
      .send({ name: 'Temp Cleanup Tester', email, password: 'password123' })
      .expect(500);
    assert.equal(response.body.error, 'Failed to write users file.');

    const tempFiles = fs.readdirSync(dataDir).filter((fileName) => fileName.includes('.tmp'));
    assert.deepEqual(tempFiles, []);
  } finally {
    if (typeof renameSpy.restore === 'function') {
      renameSpy.restore();
    } else if (renameSpy.mock?.restore) {
      renameSpy.mock.restore();
    }
    if (typeof errorSpy.restore === 'function') {
      errorSpy.restore();
    } else if (errorSpy.mock?.restore) {
      errorSpy.mock.restore();
    }
  }
});

test('partial temporary storage writes are removed after write failures', async (t) => {
  const email = `temp-partial-${Date.now()}@example.test`;
  const originalWriteFileSync = fs.writeFileSync;
  const writeSpy = t.mock.method(fs, 'writeFileSync', (filePath, data, options) => {
    const target = String(filePath);
    if (target.startsWith(dataDir) && target.includes('users.json.') && target.endsWith('.tmp')) {
      originalWriteFileSync.call(fs, filePath, 'partial temp data', options);
      throw new Error('Simulated partial write failure.');
    }
    return originalWriteFileSync.call(fs, filePath, data, options);
  });
  const errorSpy = t.mock.method(console, 'error', () => {});

  try {
    const response = await request(app)
      .post('/signup')
      .send({ name: 'Partial Temp Tester', email, password: 'password123' })
      .expect(500);
    assert.equal(response.body.error, 'Failed to write users file.');

    const tempFiles = fs.readdirSync(dataDir).filter((fileName) => fileName.includes('.tmp'));
    assert.deepEqual(tempFiles, []);
  } finally {
    if (typeof writeSpy.restore === 'function') {
      writeSpy.restore();
    } else if (writeSpy.mock?.restore) {
      writeSpy.mock.restore();
    }
    if (typeof errorSpy.restore === 'function') {
      errorSpy.restore();
    } else if (errorSpy.mock?.restore) {
      errorSpy.mock.restore();
    }
  }
});

test('atomic storage writes retry without overwriting pre-existing temporary files', async (t) => {
  const tempSuffix = '123456789abc';
  const retrySuffix = 'abcdef123456';
  const fixedNow = 1_700_000_000_000;
  const tempPath = path.join(dataDir, `users.json.${process.pid}.${fixedNow}.${tempSuffix}.tmp`);
  fs.writeFileSync(tempPath, 'pre-existing temp file');

  const originalRandomBytes = crypto.randomBytes;
  const tempSuffixes = [tempSuffix, retrySuffix];
  const randomBytesSpy = t.mock.method(crypto, 'randomBytes', (size) => {
    if (size === 6 && tempSuffixes.length) return Buffer.from(tempSuffixes.shift(), 'hex');
    return originalRandomBytes.call(crypto, size);
  });
  const nowSpy = t.mock.method(Date, 'now', () => fixedNow);

  try {
    await request(app)
      .post('/signup')
      .send({ name: 'Temp Collision Tester', email: `temp-collision-${process.pid}@example.test`, password: 'password123' })
      .expect(201);
    assert.equal(fs.readFileSync(tempPath, 'utf8'), 'pre-existing temp file');
    const user = readJsonFile('users.json').find((record) => record.email === `temp-collision-${process.pid}@example.test`);
    assert.equal(user.name, 'Temp Collision Tester');
  } finally {
    if (typeof randomBytesSpy.restore === 'function') {
      randomBytesSpy.restore();
    } else if (randomBytesSpy.mock?.restore) {
      randomBytesSpy.mock.restore();
    }
    if (typeof nowSpy.restore === 'function') {
      nowSpy.restore();
    } else if (nowSpy.mock?.restore) {
      nowSpy.mock.restore();
    }
    fs.rmSync(tempPath, { force: true });
  }
});

test('atomic storage writes use unique temporary paths within one millisecond', async (t) => {
  const firstEmail = `temp-unique-a-${Date.now()}@example.test`;
  const secondEmail = `temp-unique-b-${Date.now()}@example.test`;
  const tempPaths = [];
  const originalWriteFileSync = fs.writeFileSync;
  const writeSpy = t.mock.method(fs, 'writeFileSync', (filePath, data, options) => {
    const target = String(filePath);
    if (target.startsWith(dataDir) && target.endsWith('.tmp')) {
      tempPaths.push(target);
    }
    return originalWriteFileSync.call(fs, filePath, data, options);
  });
  const nowSpy = t.mock.method(Date, 'now', () => 1_700_000_000_000);

  try {
    await request(app)
      .post('/signup')
      .send({ name: 'Temp Unique A', email: firstEmail, password: 'password123' })
      .expect(201);

    await request(app)
      .post('/signup')
      .send({ name: 'Temp Unique B', email: secondEmail, password: 'password123' })
      .expect(201);

    assert.ok(tempPaths.length >= 4);
    assert.equal(new Set(tempPaths).size, tempPaths.length);
  } finally {
    if (typeof nowSpy.restore === 'function') {
      nowSpy.restore();
    } else if (nowSpy.mock?.restore) {
      nowSpy.mock.restore();
    }
    if (typeof writeSpy.restore === 'function') {
      writeSpy.restore();
    } else if (writeSpy.mock?.restore) {
      writeSpy.mock.restore();
    }
  }
});

test('unrecoverable task storage reads return a storage error', async (t) => {
  const email = `unrecoverable-tasks-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'Unrecoverable Tasks Tester', email, password: 'password123' })
    .expect(201);
  const login = await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);

  fs.writeFileSync(path.join(dataDir, 'tasks.json'), '{');
  const originalWriteFileSync = fs.writeFileSync;
  const writeSpy = t.mock.method(fs, 'writeFileSync', (filePath, data, options) => {
    if (String(filePath).includes(`${path.join(dataDir, 'tasks.json')}.`)) {
      throw new Error('Simulated task storage recovery failure.');
    }
    return originalWriteFileSync.call(fs, filePath, data, options);
  });
  const errorSpy = t.mock.method(console, 'error', () => {});

  try {
    const response = await request(app)
      .get('/tasks')
      .set({ Authorization: `Bearer ${login.body.token}` })
      .expect(500);
    assert.equal(response.body.error, 'Stored data is unavailable. Check the local JSON files.');
  } finally {
    if (typeof writeSpy.restore === 'function') {
      writeSpy.restore();
    } else if (writeSpy.mock?.restore) {
      writeSpy.mock.restore();
    }
    if (typeof errorSpy.restore === 'function') {
      errorSpy.restore();
    } else if (errorSpy.mock?.restore) {
      errorSpy.mock.restore();
    }
    fs.writeFileSync(path.join(dataDir, 'tasks.json'), '[]');
  }
});

test('unrecoverable session storage reads return a storage error', async (t) => {
  const email = `unrecoverable-sessions-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'Unrecoverable Sessions Tester', email, password: 'password123' })
    .expect(201);
  const login = await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);

  fs.writeFileSync(path.join(dataDir, 'sessions.json'), '{');
  const originalWriteFileSync = fs.writeFileSync;
  const writeSpy = t.mock.method(fs, 'writeFileSync', (filePath, data, options) => {
    if (String(filePath).includes(`${path.join(dataDir, 'sessions.json')}.`)) {
      throw new Error('Simulated session storage recovery failure.');
    }
    return originalWriteFileSync.call(fs, filePath, data, options);
  });
  const errorSpy = t.mock.method(console, 'error', () => {});

  try {
    const response = await request(app)
      .get('/tasks')
      .set({ Authorization: `Bearer ${login.body.token}` })
      .expect(500);
    assert.equal(response.body.error, 'Stored data is unavailable. Check the local JSON files.');
  } finally {
    if (typeof writeSpy.restore === 'function') {
      writeSpy.restore();
    } else if (writeSpy.mock?.restore) {
      writeSpy.mock.restore();
    }
    if (typeof errorSpy.restore === 'function') {
      errorSpy.restore();
    } else if (errorSpy.mock?.restore) {
      errorSpy.mock.restore();
    }
    fs.writeFileSync(path.join(dataDir, 'sessions.json'), '{}');
  }
});

test('session cleanup write failures return a storage error', async (t) => {
  const email = `session-cleanup-write-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'Session Cleanup Write Tester', email, password: 'password123' })
    .expect(201);
  const login = await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);

  const sessionsFile = path.join(dataDir, 'sessions.json');
  const sessions = readJsonFile('sessions.json');
  sessions['e'.repeat(64)] = {
    userId: 999999,
    expiresAt: new Date(Date.now() + 60_000).toISOString()
  };
  writeJsonFile('sessions.json', sessions);

  const originalWriteFileSync = fs.writeFileSync;
  const writeSpy = t.mock.method(fs, 'writeFileSync', (filePath, data, options) => {
    if (String(filePath).includes(`${sessionsFile}.`)) {
      throw new Error('Simulated session cleanup write failure.');
    }
    return originalWriteFileSync.call(fs, filePath, data, options);
  });
  const errorSpy = t.mock.method(console, 'error', () => {});

  try {
    const response = await request(app)
      .get('/tasks')
      .set({ Authorization: `Bearer ${login.body.token}` })
      .expect(500);
    assert.equal(response.body.error, 'Stored data is unavailable. Check the local JSON files.');
  } finally {
    if (typeof writeSpy.restore === 'function') {
      writeSpy.restore();
    } else if (writeSpy.mock?.restore) {
      writeSpy.mock.restore();
    }
    if (typeof errorSpy.restore === 'function') {
      errorSpy.restore();
    } else if (errorSpy.mock?.restore) {
      errorSpy.mock.restore();
    }
    fs.writeFileSync(sessionsFile, '{}');
  }
});

test('invalid session records are pruned when accessed', async () => {
  const email = `session-prune-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'Prune Tester', email, password: 'password123' })
    .expect(201);
  const login = await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);

  const auth = { Authorization: `Bearer ${login.body.token}` };
  await request(app)
    .get('/tasks')
    .set(auth)
    .expect(200);

  const sessionsFile = path.join(dataDir, 'sessions.json');
  const sessions = readJsonFile('sessions.json');
  const validUserId = sessions[login.body.token].userId;
  const invalidTokenKey = 'not-a-session-token';
  const missingUserToken = 'b'.repeat(64);
  const malformedUserIdToken = 'c'.repeat(64);
  const invalidExpiryToken = 'd'.repeat(64);
  const rolloverExpiryToken = 'e'.repeat(64);
  const naturalLanguageExpiryToken = 'f'.repeat(64);
  const coercedUserIdToken = '1'.repeat(64);
  sessions[login.body.token] = { userId: 'not-a-number', expiresAt: new Date(Date.now() + 60_000).toISOString() };
  sessions[invalidTokenKey] = { userId: validUserId, expiresAt: new Date(Date.now() + 60_000).toISOString() };
  sessions[missingUserToken] = { userId: 999999, expiresAt: new Date(Date.now() + 60_000).toISOString() };
  sessions[malformedUserIdToken] = { userId: 'bad-id', expiresAt: new Date(Date.now() + 60_000).toISOString() };
  sessions[invalidExpiryToken] = { userId: 1, expiresAt: 'not-a-date' };
  sessions[rolloverExpiryToken] = { userId: validUserId, expiresAt: '2026-02-28T24:00:00.000Z' };
  sessions[naturalLanguageExpiryToken] = { userId: validUserId, expiresAt: 'March 1, 2026' };
  sessions[coercedUserIdToken] = { userId: `${validUserId}e0`, expiresAt: new Date(Date.now() + 60_000).toISOString() };
  fs.writeFileSync(sessionsFile, JSON.stringify(sessions, null, 2));

  await request(app)
    .get('/tasks')
    .set(auth)
    .expect(401);

  const cleanedSessions = readJsonFile('sessions.json');
  assert.equal(cleanedSessions[login.body.token], undefined);
  assert.equal(cleanedSessions[invalidTokenKey], undefined);
  assert.equal(cleanedSessions[missingUserToken], undefined);
  assert.equal(cleanedSessions[malformedUserIdToken], undefined);
  assert.equal(cleanedSessions[invalidExpiryToken], undefined);
  assert.equal(cleanedSessions[rolloverExpiryToken], undefined);
  assert.equal(cleanedSessions[naturalLanguageExpiryToken], undefined);
  assert.equal(cleanedSessions[coercedUserIdToken], undefined);

  const users = JSON.parse(fs.readFileSync(path.join(dataDir, 'users.json'), 'utf8'));
  const existingUser = users.find(user => user.email === email);
  assert.equal(existingUser?.email, email);

  const sessionsWithMissingExpiry = readJsonFile('sessions.json');
  sessionsWithMissingExpiry[login.body.token] = {
    userId: existingUser.id,
    createdAt: new Date().toISOString()
  };
  writeJsonFile('sessions.json', sessionsWithMissingExpiry);

  const newLogin = await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);

  const newTokenAuth = { Authorization: `Bearer ${newLogin.body.token}` };
  await request(app)
    .get('/tasks')
    .set(newTokenAuth)
    .expect(200);

  const afterMissingExpiry = readJsonFile('sessions.json');
  assert.equal(afterMissingExpiry[login.body.token], undefined);
  assert.equal(afterMissingExpiry[invalidTokenKey], undefined);
  assert.equal(afterMissingExpiry[missingUserToken], undefined);
  assert.equal(afterMissingExpiry[malformedUserIdToken], undefined);
  assert.equal(afterMissingExpiry[invalidExpiryToken], undefined);
  assert.equal(afterMissingExpiry[rolloverExpiryToken], undefined);
  assert.equal(afterMissingExpiry[naturalLanguageExpiryToken], undefined);
  assert.equal(afterMissingExpiry[coercedUserIdToken], undefined);
  afterMissingExpiry[newLogin.body.token] = existingUser.id;
  writeJsonFile('sessions.json', afterMissingExpiry);

  await request(app)
    .get('/tasks')
    .set(newTokenAuth)
    .expect(401);

  const afterLegacyNumericSession = readJsonFile('sessions.json');
  assert.equal(afterLegacyNumericSession[newLogin.body.token], undefined);
  assert.equal(afterLegacyNumericSession[invalidTokenKey], undefined);
  assert.equal(afterLegacyNumericSession[missingUserToken], undefined);
  assert.equal(afterLegacyNumericSession[malformedUserIdToken], undefined);
  assert.equal(afterLegacyNumericSession[invalidExpiryToken], undefined);
  assert.equal(afterLegacyNumericSession[rolloverExpiryToken], undefined);
  assert.equal(afterLegacyNumericSession[naturalLanguageExpiryToken], undefined);
  assert.equal(afterLegacyNumericSession[coercedUserIdToken], undefined);
});

test('malformed array records in storage do not break auth or task routes', async () => {
  const email = `malformed-records-${Date.now()}@example.test`;
  writeJsonFile('users.json', [
    null,
    42,
    [],
    { id: 7, name: 'Existing User', email: 'existing@example.test', password: 'not-a-real-hash' }
  ]);
  writeJsonFile('tasks.json', [
    null,
    false,
    [],
    {
      id: 21,
      userId: 999999,
      title: 'Other workspace task',
      description: 'This should be ignored for the new user.',
      completed: false,
      priority: 'high',
      dueDate: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    }
  ]);

  await request(app)
    .post('/signup')
    .send({ name: 'Malformed Records Tester', email, password: 'password123' })
    .expect(201);

  const login = await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);
  const auth = { Authorization: `Bearer ${login.body.token}` };

  const tasks = await request(app)
    .get('/tasks')
    .set(auth)
    .expect(200);
  assert.equal(tasks.body.length, 1);
  assert.equal(tasks.body[0].title, 'Welcome to RisingCurve Tasks');

  const created = await request(app)
    .post('/tasks')
    .set(auth)
    .send({
      title: 'Recovered task',
      description: 'Creation should ignore malformed persisted records.',
      completed: false,
      priority: 'medium'
    })
    .expect(201);
  assert.equal(created.body.id, 23);

  const stats = await request(app)
    .get('/tasks/stats')
    .set(auth)
    .expect(200);
  assert.equal(stats.body.total, 2);
});

test('signup avoids inheriting orphaned tasks from reused user ids', async () => {
  const email = `orphan-task-${Date.now()}@example.test`;
  writeJsonFile('users.json', []);
  writeJsonFile('tasks.json', [{
    id: 1,
    userId: 1,
    title: 'Orphaned task',
    description: 'This task belonged to a user record that no longer exists.',
    completed: false,
    priority: 'high',
    dueDate: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  }]);

  await request(app)
    .post('/signup')
    .send({ name: 'Orphan Task Tester', email, password: 'password123' })
    .expect(201);
  const user = readJsonFile('users.json').find((record) => record && record.email === email);
  assert.equal(user.id, 2);

  const login = await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);
  const tasks = await request(app)
    .get('/tasks')
    .set({ Authorization: `Bearer ${login.body.token}` })
    .expect(200);

  assert.deepEqual(
    tasks.body.map((task) => task.title),
    ['Welcome to RisingCurve Tasks']
  );
});

test('demo login avoids inheriting orphaned tasks from reused user ids', async () => {
  writeJsonFile('users.json', []);
  writeJsonFile('tasks.json', [{
    id: 1,
    userId: 1,
    title: 'Orphaned demo task',
    description: 'This task should not become the demo workspace.',
    completed: false,
    priority: 'high',
    dueDate: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  }]);

  const login = await request(app)
    .post('/demo-login')
    .expect(200);
  assert.equal(login.body.email, 'demo@local.test');

  const demoUser = readJsonFile('users.json').find((record) => record && record.email === 'demo@local.test');
  assert.equal(demoUser.id, 2);

  const tasks = await request(app)
    .get('/tasks')
    .set({ Authorization: `Bearer ${login.body.token}` })
    .expect(200);

  assert.equal(tasks.body.length, 4);
  assert.equal(tasks.body.some((task) => task.title === 'Orphaned demo task'), false);
});

test('demo login normalizes legacy demo profile fields', async () => {
  writeJsonFile('users.json', [{
    id: 51,
    name: ['not', 'a', 'name'],
    email: ' DEMO@LOCAL.TEST ',
    password: 'not-used-for-demo-login'
  }]);
  writeJsonFile('tasks.json', []);

  const login = await request(app)
    .post('/demo-login')
    .expect(200);
  assert.equal(login.body.name, 'Demo User');
  assert.equal(login.body.email, 'demo@local.test');

  const demoUser = readJsonFile('users.json').find((record) => record && record.id === 51);
  assert.equal(demoUser.name, 'Demo User');
  assert.equal(demoUser.email, 'demo@local.test');
});

test('demo login repairs malformed legacy demo user ids', async () => {
  writeJsonFile('users.json', [{
    id: 'not-a-valid-id',
    name: 'Demo User',
    email: 'demo@local.test',
    password: 'not-used-for-demo-login'
  }]);
  writeJsonFile('tasks.json', [{
    id: 1,
    userId: 1,
    title: 'Existing orphaned demo task',
    description: 'This should stay outside the repaired demo account.',
    completed: false,
    priority: 'high',
    dueDate: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  }]);

  const login = await request(app)
    .post('/demo-login')
    .expect(200);

  const demoUser = readJsonFile('users.json').find((record) => record && record.email === 'demo@local.test');
  assert.equal(demoUser.id, 2);

  const sessions = readJsonFile('sessions.json');
  assert.equal(sessions[login.body.token].userId, 2);

  const tasks = await request(app)
    .get('/tasks')
    .set({ Authorization: `Bearer ${login.body.token}` })
    .expect(200);
  assert.equal(tasks.body.length, 4);
  assert.equal(tasks.body.some((task) => task.title === 'Existing orphaned demo task'), false);
});

test('demo login fails cleanly when demo task ids are exhausted', async () => {
  const existingTaskId = Number.MAX_SAFE_INTEGER - 2;
  writeJsonFile('users.json', []);
  writeJsonFile('tasks.json', [{
    id: existingTaskId,
    userId: 1,
    title: 'High id orphaned task',
    description: 'This task leaves too few safe ids for demo seeding.',
    completed: false,
    priority: 'high',
    dueDate: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  }]);
  writeJsonFile('sessions.json', {});

  const response = await request(app)
    .post('/demo-login')
    .expect(500);
  assert.equal(response.body.error, 'Failed to seed demo tasks.');

  const users = readJsonFile('users.json');
  assert.equal(users.some((record) => record && record.email === 'demo@local.test'), false);
  assert.deepEqual(readJsonFile('sessions.json'), {});

  const tasks = readJsonFile('tasks.json');
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].id, existingTaskId);
  assert.equal(tasks.some((task) => task && task.userId === 2), false);
});

test('demo login rolls back new demo data when session creation fails', async (t) => {
  const collisionToken = 'e'.repeat(64);
  writeJsonFile('users.json', []);
  writeJsonFile('tasks.json', []);
  writeJsonFile('sessions.json', {
    [collisionToken]: {
      userId: 1,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString()
    }
  });

  const originalRandomBytes = crypto.randomBytes;
  const randomBytesSpy = t.mock.method(crypto, 'randomBytes', (size) => {
    if (size === 32) return Buffer.from(collisionToken, 'hex');
    return originalRandomBytes.call(crypto, size);
  });

  try {
    const response = await request(app)
      .post('/demo-login')
      .expect(500);
    assert.equal(response.body.error, 'Failed to create session.');

    assert.deepEqual(readJsonFile('users.json'), []);
    assert.deepEqual(readJsonFile('tasks.json'), []);
    assert.deepEqual(Object.keys(readJsonFile('sessions.json')), [collisionToken]);
  } finally {
    if (typeof randomBytesSpy.restore === 'function') {
      randomBytesSpy.restore();
    } else if (randomBytesSpy.mock?.restore) {
      randomBytesSpy.mock.restore();
    }
  }
});

test('task routes tolerate numeric ids persisted as strings', async () => {
  const email = `string-task-id-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'String Task ID Tester', email, password: 'password123' })
    .expect(201);
  const login = await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);
  const auth = { Authorization: `Bearer ${login.body.token}` };
  const user = readJsonFile('users.json').find((record) => record && record.email === email);

  writeJsonFile('tasks.json', [{
    id: '101',
    userId: String(user.id),
    title: 'String id task',
    description: 'This task should remain addressable by the API.',
    completed: false,
    priority: 'high',
    dueDate: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  }]);

  const listed = await request(app)
    .get('/tasks')
    .set(auth)
    .expect(200);
  assert.equal(listed.body.length, 1);
  assert.equal(listed.body[0].id, 101);
  assert.equal(listed.body[0].userId, user.id);

  const toggled = await request(app)
    .patch('/tasks/101/toggle')
    .set(auth)
    .expect(200);
  assert.equal(toggled.body.id, 101);
  assert.equal(toggled.body.userId, user.id);
  assert.equal(toggled.body.completed, true);

  const stored = readJsonFile('tasks.json')[0];
  assert.equal(stored.id, 101);
  assert.equal(stored.userId, user.id);
});

test('task routes reject persisted id coercion formats', async () => {
  const email = `coerced-task-id-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'Coerced Task ID Tester', email, password: 'password123' })
    .expect(201);
  const login = await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);
  const auth = { Authorization: `Bearer ${login.body.token}` };
  const user = readJsonFile('users.json').find((record) => record && record.email === email);

  writeJsonFile('tasks.json', [
    {
      id: '9000e1',
      userId: String(user.id),
      title: 'Scientific notation id task',
      description: 'This task id should not be coerced into a number.',
      completed: false,
      priority: 'high',
      dueDate: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    },
    {
      id: 601,
      userId: `${user.id}e0`,
      title: 'Scientific notation user id task',
      description: 'This user id should not be coerced into a number.',
      completed: false,
      priority: 'medium',
      dueDate: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    },
    {
      id: '602',
      userId: String(user.id),
      title: 'Decimal string id task',
      description: 'Plain decimal strings remain supported for legacy data.',
      completed: false,
      priority: 'low',
      dueDate: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    }
  ]);

  const listed = await request(app)
    .get('/tasks')
    .set(auth)
    .expect(200);
  assert.deepEqual(
    listed.body.map((task) => task.title),
    ['Decimal string id task']
  );

  const created = await request(app)
    .post('/tasks')
    .set(auth)
    .send({
      title: 'Next decimal id task',
      description: 'New ids should ignore malformed persisted id strings.',
      completed: false,
      priority: 'medium'
    })
    .expect(201);
  assert.equal(created.body.id, 603);
});

test('task routes normalize legacy completed strings', async () => {
  const email = `task-completed-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'Task Completed Tester', email, password: 'password123' })
    .expect(201);
  const login = await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);
  const auth = { Authorization: `Bearer ${login.body.token}` };
  const user = readJsonFile('users.json').find((record) => record && record.email === email);

  writeJsonFile('tasks.json', [
    {
      id: 151,
      userId: user.id,
      title: 'Legacy false completed task',
      description: 'The string false should remain active.',
      completed: 'false',
      priority: 'high',
      dueDate: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    },
    {
      id: 152,
      userId: user.id,
      title: 'Legacy true completed task',
      description: 'The string true should remain completed.',
      completed: 'true',
      priority: 'low',
      dueDate: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    }
  ]);

  const activeTasks = await request(app)
    .get('/tasks?filter=active')
    .set(auth)
    .expect(200);
  assert.deepEqual(
    activeTasks.body.map((task) => task.title),
    ['Legacy false completed task']
  );
  assert.equal(activeTasks.body[0].completed, false);

  const stats = await request(app)
    .get('/tasks/stats')
    .set(auth)
    .expect(200);
  assert.equal(stats.body.completed, 1);
  assert.equal(stats.body.active, 1);

  const toggled = await request(app)
    .patch('/tasks/151/toggle')
    .set(auth)
    .expect(200);
  assert.equal(toggled.body.completed, true);

  const storedTask = readJsonFile('tasks.json').find((task) => task.id === 151);
  assert.equal(storedTask.completed, true);
});

test('record creation fails cleanly when persisted ids are exhausted', async () => {
  const signupEmail = `id-exhausted-signup-${Date.now()}@example.test`;
  writeJsonFile('users.json', []);
  writeJsonFile('tasks.json', [{
    id: 1,
    userId: Number.MAX_SAFE_INTEGER,
    title: 'Exhausted user id task',
    description: 'This record should prevent unsafe user id allocation.',
    completed: false,
    priority: 'medium',
    dueDate: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  }]);

  const signup = await request(app)
    .post('/signup')
    .send({ name: 'ID Exhausted Signup', email: signupEmail, password: 'password123' })
    .expect(500);
  assert.equal(signup.body.error, 'Unable to allocate a new record id.');

  const taskEmail = `id-exhausted-task-${Date.now()}@example.test`;
  writeJsonFile('users.json', []);
  writeJsonFile('tasks.json', []);
  await request(app)
    .post('/signup')
    .send({ name: 'ID Exhausted Task', email: taskEmail, password: 'password123' })
    .expect(201);
  const login = await request(app)
    .post('/login')
    .send({ email: taskEmail, password: 'password123' })
    .expect(200);
  const user = readJsonFile('users.json').find((record) => record.email === taskEmail);

  writeJsonFile('tasks.json', [{
    id: Number.MAX_SAFE_INTEGER,
    userId: user.id,
    title: 'Exhausted task id',
    description: 'This record should prevent unsafe task id allocation.',
    completed: false,
    priority: 'medium',
    dueDate: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  }]);

  const created = await request(app)
    .post('/tasks')
    .set({ Authorization: `Bearer ${login.body.token}` })
    .send({
      title: 'Cannot allocate id',
      description: 'Unsafe task ids should not be created.',
      completed: false,
      priority: 'medium',
      dueDate: null
    })
    .expect(500);
  assert.equal(created.body.error, 'Unable to allocate a new record id.');
  writeJsonFile('users.json', []);
  writeJsonFile('tasks.json', []);
  writeJsonFile('sessions.json', {});
});

test('task API responses strip unknown persisted fields', async () => {
  const email = `task-schema-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'Task Schema Tester', email, password: 'password123' })
    .expect(201);
  const login = await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);
  const auth = { Authorization: `Bearer ${login.body.token}` };
  const user = readJsonFile('users.json').find((record) => record && record.email === email);
  const allowedTaskKeys = [
    'completed',
    'createdAt',
    'description',
    'dueDate',
    'id',
    'priority',
    'title',
    'updatedAt',
    'userId'
  ].sort();
  const persistedTask = {
    id: 201,
    userId: user.id,
    title: 'Schema task',
    description: 'Unknown persisted fields should not leave the API.',
    completed: false,
    priority: 'high',
    dueDate: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    secretToken: 'do-not-return',
    privateNotes: { text: 'not part of the task schema' }
  };

  writeJsonFile('tasks.json', [persistedTask]);

  const listed = await request(app)
    .get('/tasks')
    .set(auth)
    .expect(200);
  assert.deepEqual(Object.keys(listed.body[0]).sort(), allowedTaskKeys);
  assert.equal(listed.body[0].secretToken, undefined);

  const fetched = await request(app)
    .get('/tasks/201')
    .set(auth)
    .expect(200);
  assert.deepEqual(Object.keys(fetched.body).sort(), allowedTaskKeys);
  assert.equal(fetched.body.privateNotes, undefined);

  const toggled = await request(app)
    .patch('/tasks/201/toggle')
    .set(auth)
    .expect(200);
  assert.deepEqual(Object.keys(toggled.body).sort(), allowedTaskKeys);
  assert.equal(toggled.body.secretToken, undefined);
  assert.equal(readJsonFile('tasks.json')[0].secretToken, undefined);

  writeJsonFile('tasks.json', [{ ...persistedTask, secretToken: 'do-not-return-on-update' }]);
  const updated = await request(app)
    .put('/tasks/201')
    .set(auth)
    .send({
      title: 'Updated schema task',
      description: 'Update should rewrite only supported fields.',
      completed: true,
      priority: 'low',
      dueDate: null
    })
    .expect(200);
  assert.deepEqual(Object.keys(updated.body).sort(), allowedTaskKeys);
  assert.equal(readJsonFile('tasks.json')[0].secretToken, undefined);

  writeJsonFile('tasks.json', [{ ...persistedTask, secretToken: 'do-not-return-on-delete' }]);
  const deleted = await request(app)
    .delete('/tasks/201')
    .set(auth)
    .expect(200);
  assert.deepEqual(Object.keys(deleted.body).sort(), allowedTaskKeys);
  assert.equal(deleted.body.secretToken, undefined);
});

test('task routes normalize malformed timestamps before sorting and response', async () => {
  const email = `task-time-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'Task Time Tester', email, password: 'password123' })
    .expect(201);
  const login = await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);
  const auth = { Authorization: `Bearer ${login.body.token}` };
  const user = readJsonFile('users.json').find((record) => record && record.email === email);

  writeJsonFile('tasks.json', [
    {
      id: 301,
      userId: user.id,
      title: 'Invalid timestamp task',
      description: 'Malformed timestamps should not poison sorting.',
      completed: false,
      priority: 'high',
      dueDate: null,
      createdAt: 'not-a-date',
      updatedAt: 'also-not-a-date'
    },
    {
      id: 303,
      userId: user.id,
      title: 'Rollover timestamp task',
      description: 'Timestamps that JavaScript can roll over should still be rejected.',
      completed: false,
      priority: 'high',
      dueDate: null,
      createdAt: 'March 1, 2026',
      updatedAt: '2026-02-28T24:00:00.000Z'
    },
    {
      id: 302,
      userId: user.id,
      title: 'Valid timestamp task',
      description: 'Valid timestamps should sort ahead of invalid values.',
      completed: false,
      priority: 'high',
      dueDate: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z'
    }
  ]);

  const byCreatedAt = await request(app)
    .get('/tasks?sort=createdAt')
    .set(auth)
    .expect(200);
  assert.deepEqual(
    byCreatedAt.body.map((task) => task.title),
    ['Valid timestamp task', 'Invalid timestamp task', 'Rollover timestamp task']
  );
  assert.equal(byCreatedAt.body[1].createdAt, null);
  assert.equal(byCreatedAt.body[1].updatedAt, null);
  assert.equal(byCreatedAt.body[2].createdAt, null);
  assert.equal(byCreatedAt.body[2].updatedAt, null);

  const byPriority = await request(app)
    .get('/tasks?sort=priority')
    .set(auth)
    .expect(200);
  assert.deepEqual(
    byPriority.body.map((task) => task.title),
    ['Valid timestamp task', 'Invalid timestamp task', 'Rollover timestamp task']
  );

  const toggled = await request(app)
    .patch('/tasks/301/toggle')
    .set(auth)
    .expect(200);
  assert.match(toggled.body.createdAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.match(toggled.body.updatedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

  const storedTask = readJsonFile('tasks.json').find((task) => task.id === 301);
  assert.equal(storedTask.createdAt, toggled.body.createdAt);
  assert.equal(storedTask.updatedAt, toggled.body.updatedAt);
});

test('task creation stores matching creation and update timestamps', async () => {
  const email = `task-create-time-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'Task Create Time Tester', email, password: 'password123' })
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
      title: 'Timestamp consistency task',
      description: 'Creation timestamps should be stable.',
      completed: false,
      priority: 'medium',
      dueDate: null
    })
    .expect(201);

  assert.equal(created.body.createdAt, created.body.updatedAt);
  const storedTask = readJsonFile('tasks.json').find((task) => task.id === created.body.id);
  assert.equal(storedTask.createdAt, created.body.createdAt);
  assert.equal(storedTask.updatedAt, created.body.updatedAt);
});

test('signup default task stores matching creation and update timestamps', async () => {
  const email = `default-task-time-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'Default Task Time Tester', email, password: 'password123' })
    .expect(201);

  const user = readJsonFile('users.json').find((record) => record && record.email === email);
  const defaultTask = readJsonFile('tasks.json').find((task) => (
    task.userId === user.id &&
    task.title === 'Welcome to RisingCurve Tasks'
  ));
  assert.equal(defaultTask.createdAt, defaultTask.updatedAt);
});

test('task routes clamp overlong persisted text fields', async () => {
  const email = `task-text-${Date.now()}@example.test`;
  await request(app)
    .post('/signup')
    .send({ name: 'Task Text Tester', email, password: 'password123' })
    .expect(201);
  const login = await request(app)
    .post('/login')
    .send({ email, password: 'password123' })
    .expect(200);
  const auth = { Authorization: `Bearer ${login.body.token}` };
  const user = readJsonFile('users.json').find((record) => record && record.email === email);

  writeJsonFile('tasks.json', [{
    id: 501,
    userId: user.id,
    title: ` ${'T'.repeat(140)} `,
    description: ` ${'D'.repeat(1220)} `,
    completed: false,
    priority: 'medium',
    dueDate: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString()
  }]);

  const listed = await request(app)
    .get('/tasks')
    .set(auth)
    .expect(200);
  assert.equal(listed.body[0].title.length, 120);
  assert.equal(listed.body[0].description.length, 1200);
  assert.equal(listed.body[0].title.startsWith('T'), true);
  assert.equal(listed.body[0].description.startsWith('D'), true);

  const toggled = await request(app)
    .patch('/tasks/501/toggle')
    .set(auth)
    .expect(200);
  assert.equal(toggled.body.title.length, 120);
  assert.equal(toggled.body.description.length, 1200);

  const stored = readJsonFile('tasks.json')[0];
  assert.equal(stored.title.length, 120);
  assert.equal(stored.description.length, 1200);
});

test('malformed pbkdf2 records are rejected before expensive verification', async (t) => {
  const email = `poisoned-hash-${Date.now()}@example.test`;
  const salt = 'a'.repeat(32);
  const hash = 'b'.repeat(64);
  let pbkdf2Calls = 0;
  const pbkdf2Spy = t.mock.method(crypto, 'pbkdf2Sync', () => {
    pbkdf2Calls += 1;
    throw new Error('Malformed hashes should not trigger PBKDF2 verification.');
  });

  try {
    writeJsonFile('users.json', [{
      id: 401,
      name: 'Poisoned Hash',
      email,
      password: `pbkdf2$999999999$${salt}$${hash}`
    }]);

    await request(app)
      .post('/login')
      .send({ email, password: 'password123' })
      .expect(401);

    writeJsonFile('users.json', [{
      id: 402,
      name: 'Scientific Iteration Hash',
      email,
      password: `pbkdf2$2.1e5$${salt}$${hash}`
    }]);

    await request(app)
      .post('/login')
      .send({ email, password: 'password123' })
      .expect(401);

    writeJsonFile('users.json', [{
      id: 403,
      name: 'Malformed Salt',
      email,
      password: `pbkdf2$210000$${'a'.repeat(34)}$${hash}`
    }]);

    await request(app)
      .post('/login')
      .send({ email, password: 'password123' })
      .expect(401);

    assert.equal(pbkdf2Calls, 0);
  } finally {
    if (typeof pbkdf2Spy.restore === 'function') {
      pbkdf2Spy.restore();
    } else if (pbkdf2Spy.mock?.restore) {
      pbkdf2Spy.mock.restore();
    }
  }
});
