'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { openDatabase } = require('../src/db');
const { hashPassword, hashToken, csrfTokenForSession } = require('../src/auth');
const repositories = require('../src/repositories');

function expressHarness() {
  const app = {
    routes: [],
    middleware: [],
    use(fn) { this.middleware.push(fn); return this; },
    get(route, ...handlers) { this.routes.push({ method: 'GET', route, handlers }); return this; },
    post(route, ...handlers) { this.routes.push({ method: 'POST', route, handlers }); return this; },
    disable() { return this; },
    set() { return this; },
    listen() { return { close(callback) { callback?.(); } }; },
  };
  const express = () => app;
  express.json = () => Object.assign((_req, _res, next) => next(), { harnessKind: 'json' });
  express.static = () => Object.assign((_req, _res, next) => next(), { harnessKind: 'static' });
  return { app, express };
}

function matchRoute(route, pathname) {
  const routeParts = route.split('/').filter(Boolean);
  const pathParts = pathname.split('/').filter(Boolean);
  if (routeParts.length !== pathParts.length) return null;
  const params = {};
  for (let index = 0; index < routeParts.length; index += 1) {
    if (routeParts[index].startsWith(':')) params[routeParts[index].slice(1)] = decodeURIComponent(pathParts[index]);
    else if (routeParts[index] !== pathParts[index]) return null;
  }
  return params;
}

async function callRoute(app, method, url, options = {}) {
  const parsed = new URL(url, 'https://theoserver.test');
  const entry = app.routes.map((route) => ({ route, params: matchRoute(route.route, parsed.pathname) }))
    .find(({ route, params }) => route.method === method && params);
  assert.ok(entry, `route not found: ${method} ${parsed.pathname}`);
  const headers = { host: 'theoserver.test', ...(options.headers || {}) };
  const req = {
    method,
    path: parsed.pathname,
    originalUrl: parsed.pathname + parsed.search,
    params: entry.params,
    query: Object.fromEntries(parsed.searchParams),
    body: options.body || {},
    headers,
    ip: options.ip || '198.51.100.40',
    get(name) { return headers[name.toLowerCase()]; },
  };
  const res = {
    statusCode: 200,
    headers: {},
    setHeader(name, value) { this.headers[name.toLowerCase()] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; this.finished = true; finish(); return this; },
    sendFile(file) { this.file = file; this.finished = true; finish(); return this; },
    redirect(code, location) { this.statusCode = code; this.location = location; this.finished = true; finish(); return this; },
  };
  const middleware = app.middleware.slice(0, app.middleware.findIndex((fn) => fn.harnessKind === 'static'));
  let index = 0;
  let error;
  let resolveFinished;
  const finished = new Promise((resolve) => { resolveFinished = resolve; });
  function finish() { resolveFinished(); }
  const next = async (value) => {
    if (value) { error = value; res.statusCode = value.status || 500; res.finished = true; finish(); return; }
    if (res.finished) return;
    const fn = [...middleware, ...entry.route.handlers][index++];
    if (!fn) return;
    try { await fn(req, res, next); } catch (caught) { error = caught; res.statusCode = caught.status || 500; res.finished = true; }
  };
  await next();
  if (!res.finished) await Promise.race([finished, new Promise((resolve) => setTimeout(resolve, 3000))]);
  if (error) res.error = error;
  return { req, res };
}

test('Express routes enforce visibility, sessions, permissions, admin and stored SMTP outcomes', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'theo-routes-'));
  const databasePath = path.join(directory, 'theo.sqlite');
  const previous = {
    sqlite: process.env.SQLITE_PATH,
    mailDryRun: process.env.MAIL_DRY_RUN,
    port: process.env.PORT,
    trustProxy: process.env.TRUST_PROXY,
  };
  process.env.SQLITE_PATH = databasePath;
  process.env.MAIL_DRY_RUN = '1';
  process.env.PORT = '0';
  process.env.TRUST_PROXY = '';

  const harness = expressHarness();
  let smtpFail = false;
  const originalLoad = Module._load;
  Module._load = function(request, parent, isMain) {
    if (request === 'express') return harness.express;
    if (request === 'nodemailer') return {
      createTransport() {
        return {
          async sendMail() {
            if (smtpFail) throw Object.assign(new Error('simulated transport failure'), { responseCode: 451 });
            return { messageId: 'mock-message' };
          },
        };
      },
    };
    return originalLoad.call(this, request, parent, isMain);
  };

  let database;
  try {
    global.fetch = async () => ({ status: 200, body: { cancel: async () => {} } });
    require('../server');
    Module._load = originalLoad;
    database = openDatabase(databasePath);
    t.after(() => {
      database.close();
      fs.rmSync(directory, { recursive: true, force: true });
      for (const [key, value] of Object.entries({ SQLITE_PATH: previous.sqlite, MAIL_DRY_RUN: previous.mailDryRun, PORT: previous.port, TRUST_PROXY: previous.trustProxy })) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
    });

    await new Promise((resolve) => setImmediate(resolve));
    const publicResponse = await callRoute(harness.app, 'GET', '/api/services');
    assert.deepEqual(publicResponse.res.body.services.map((service) => service.id), ['jellyfin']);

    const privateAnonymous = await callRoute(harness.app, 'GET', '/api/services/code');
    assert.equal(privateAnonymous.res.statusCode, 401);

    const now = new Date().toISOString();
    const userId = repositories.createUser(database, {
      email: 'member@example.com', displayName: 'Member', passwordHash: await hashPassword('correct horse battery'), role: 'user',
    });
    const adminId = repositories.createUser(database, {
      email: 'admin@example.com', displayName: 'Admin', passwordHash: await hashPassword('admin password long'), role: 'admin',
    });

    const login = await callRoute(harness.app, 'POST', '/api/auth/login', {
      headers: { origin: 'https://theoserver.test' },
      body: { email: 'member@example.com', password: 'correct horse battery' },
    });
    assert.equal(login.res.statusCode, 200);
    const cookie = login.res.headers['set-cookie'];
    assert.ok(cookie, JSON.stringify({ body: login.res.body, headers: login.res.headers }));
    const rawSession = cookie.split(';')[0].split('=').slice(1).join('=');
    const csrf = login.res.body.csrfToken;
    const memberCookie = `theo_session=${decodeURIComponent(rawSession)}`;

    const privateNoGrant = await callRoute(harness.app, 'GET', '/api/services/code', { headers: { cookie: memberCookie } });
    assert.equal(privateNoGrant.res.statusCode, 403);
    repositories.setServicePermission(database, userId, 'code', 'read');
    const readOnly = await callRoute(harness.app, 'GET', '/api/services/code', { headers: { cookie: memberCookie } });
    assert.equal(readOnly.res.statusCode, 200);
    assert.equal(readOnly.res.body.service.url, '');
    repositories.setServicePermission(database, userId, 'code', 'access');
    const allowed = await callRoute(harness.app, 'GET', '/api/services/code', { headers: { cookie: memberCookie } });
    assert.equal(allowed.res.statusCode, 200);
    assert.match(allowed.res.body.service.url, /^https:/);

    const adminUnauthorized = await callRoute(harness.app, 'GET', '/api/admin/movie-requests');
    assert.equal(adminUnauthorized.res.statusCode, 401);
    const badCsrf = await callRoute(harness.app, 'POST', '/api/auth/logout', { headers: { cookie: memberCookie, 'x-csrf-token': 'wrong' } });
    assert.equal(badCsrf.res.statusCode, 403);

    const adminToken = 'admin-test-session-token';
    repositories.createSession(database, {
      id: hashToken(adminToken), userId: adminId, csrfTokenHash: hashToken(csrfTokenForSession(adminToken)),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const adminCookie = `theo_session=${adminToken}`;
    const adminHistory = await callRoute(harness.app, 'GET', '/api/admin/movie-requests?limit=1&offset=0', { headers: { cookie: adminCookie } });
    assert.equal(adminHistory.res.statusCode, 200);
    assert.equal(adminHistory.res.body.limit, 1);

    const sseAnonymous = await callRoute(harness.app, 'GET', '/api/admin/movie-requests/events');
    assert.equal(sseAnonymous.res.statusCode, 401);

    smtpFail = false;
    const requestOk = await callRoute(harness.app, 'POST', '/api/demande', {
      body: { openedAt: 0, title: 'Film saved', year: '2020', name: 'Viewer', email: 'viewer@example.com' },
    });
    assert.equal(requestOk.res.statusCode, 202);
    assert.equal(requestOk.res.body.stored, true);
    assert.equal(requestOk.res.body.mailStatus, 'sent');

    smtpFail = true;
    const requestMailFail = await callRoute(harness.app, 'POST', '/api/demande', {
      body: { openedAt: 0, title: 'Mail retry', year: '', name: 'Tester', email: '' },
      ip: '198.51.100.41',
    });
    assert.equal(requestMailFail.res.statusCode, 202);
    assert.equal(requestMailFail.res.body.stored, true);
    assert.equal(requestMailFail.res.body.mailStatus, 'failed');
    const stored = repositories.listMovieRequests(database, 10);
    assert.equal(stored.length, 2);
    assert.equal(stored.find((item) => item.title === 'Mail retry').mail_attempt_count, 1);

    const stats = await callRoute(harness.app, 'GET', '/api/admin/movie-requests/stats', { headers: { cookie: adminCookie } });
    assert.equal(stats.res.statusCode, 200);
    assert.equal(stats.res.body.total, 2);
    assert.equal(stats.res.body.pending, 2);
  } finally {
    Module._load = originalLoad;
  }
});
