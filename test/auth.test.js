'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../src/db');
const { runMigrations } = require('../src/migrations');
const repositories = require('../src/repositories');
const auth = require('../src/auth');

function databaseContext(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'theo-auth-'));
  const database = openDatabase(path.join(directory, 'test.sqlite'));
  runMigrations(database, path.join(__dirname, '..', 'migrations'));
  t.after(() => { database.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  return database;
}

test('Argon2id hashes verify and reject wrong passwords', async () => {
  const encoded = await auth.hashPassword('correct horse battery');
  assert.match(encoded, /^argon2id\$v=19\$/);
  assert.equal(await auth.verifyPassword('correct horse battery', encoded), true);
  assert.equal(await auth.verifyPassword('wrong password', encoded), false);
  await assert.rejects(() => auth.hashPassword('short'));
});

test('sessions require active users, expiry and valid CSRF', (t) => {
  const database = databaseContext(t);
  const now = new Date().toISOString();
  const userId = repositories.createUser(database, {
    email: 'member@example.com', displayName: 'Member', passwordHash: 'argon2id-placeholder', role: 'user',
  });
  const token = auth.generateOpaqueToken();
  const csrf = auth.csrfTokenForSession(token);
  const sessionId = auth.hashToken(token);
  repositories.createSession(database, {
    id: sessionId,
    userId,
    csrfTokenHash: auth.hashToken(csrf),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  });

  const req = { headers: { cookie: `theo_session=${encodeURIComponent(token)}` } };
  const res = {
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  let called = false;
  auth.requireSession(database)(req, res, () => { called = true; });
  assert.equal(called, true);
  assert.equal(req.user.id, userId);

  req.headers['x-csrf-token'] = csrf;
  auth.requireCsrf()(req, res, () => { called = 'csrf'; });
  assert.equal(called, 'csrf');
  req.headers['x-csrf-token'] = 'wrong';
  auth.requireCsrf()(req, res, () => { called = 'bad'; });
  assert.equal(called, 'csrf');
  assert.equal(res.statusCode, 403);
});

test('service permissions are enforced server-side and admins bypass grants', (t) => {
  const database = databaseContext(t);
  const now = new Date().toISOString();
  const member = repositories.createUser(database, {
    email: 'member@example.com', displayName: 'Member', passwordHash: 'hash', role: 'user',
  });
  const admin = repositories.createUser(database, {
    email: 'admin@example.com', displayName: 'Admin', passwordHash: 'hash', role: 'admin',
  });
  repositories.syncServices(database, [
    { id: 'private', name: 'Private', public: false },
    { id: 'public', name: 'Public', public: true },
  ]);

  const middleware = auth.requireServicePermission(database, 'access');
  const req = { params: { id: 'private' }, user: { id: member, role: 'user' } };
  const res = { status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; } };
  let nextCalled = false;
  middleware(req, res, () => { nextCalled = true; });
  assert.equal(res.statusCode, 403);
  assert.equal(nextCalled, false);

  repositories.setServicePermission(database, member, 'private', 'access');
  middleware(req, res, () => { nextCalled = true; });
  assert.equal(nextCalled, true);

  nextCalled = false;
  middleware({ params: { id: 'private' }, user: { id: admin, role: 'admin' } }, res, () => { nextCalled = true; });
  assert.equal(nextCalled, true);
  assert.equal(repositories.canAccessService(database, member, 'public', 'user'), true);
  assert.equal(repositories.canAccessService(database, member, 'private', 'user'), true);
});

test('malformed cookies do not throw and cookies have secure flags', () => {
  assert.deepEqual(auth.parseCookies('bad=%E0%A4%A; ok=value'), { ok: 'value' });
  const options = auth.sessionCookieOptions();
  assert.equal(options.httpOnly, true);
  assert.equal(options.secure, true);
  assert.equal(options.sameSite, 'lax');
});
