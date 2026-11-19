'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { openDatabase } = require('../src/db');
const { runMigrations } = require('../src/migrations');
const repositories = require('../src/repositories');
const { attemptMovieRequest } = require('../src/movie-mail');

function context(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'theo-mail-'));
  const database = openDatabase(path.join(directory, 'test.sqlite'));
  runMigrations(database, path.join(__dirname, '..', 'migrations'));
  const now = new Date().toISOString();
  const request = repositories.createMovieRequest(database, {
    requesterUserId: null,
    email: 'person@example.com',
    name: 'Test',
    title: 'Test film',
    year: 2025,
    note: 'Original version',
    ipHash: 'opaque-hash',
  });
  t.after(() => { database.close(); fs.rmSync(directory, { recursive: true, force: true }); });
  return { database, request };
}

const base = (database, requestId, transporter) => ({
  database,
  requestId,
  transporter,
  mailTo: ['admin@example.com'],
  mailFrom: 'noreply@example.com',
  siteName: 'Theo Server',
  log: { info() {}, error() {} },
});

test('SMTP success stores sent state and sends once', async (t) => {
  const { database, request } = context(t);
  let sends = 0;
  const result = await attemptMovieRequest(base(database, request.id, {
    async sendMail(message) { sends += 1; assert.match(message.text, /Test film/); return {}; },
  }));
  assert.equal(result.status, 'sent');
  assert.equal(sends, 1);
  const stored = repositories.getMovieRequest(database, request.id);
  assert.equal(stored.request_status, 'pending');
  assert.equal(stored.mail_status, 'sent');
  assert.equal(stored.mail_attempt_count, 1);
});

test('SMTP failure is retained and delayed with bounded retries', async (t) => {
  const { database, request } = context(t);
  const result = await attemptMovieRequest(base(database, request.id, {
    async sendMail() { throw Object.assign(new Error('temporary relay failure'), { responseCode: 451 }); },
  }));
  const stored = repositories.getMovieRequest(database, request.id);
  assert.equal(result.status, 'failed');
  assert.equal(stored.mail_status, 'failed');
  assert.equal(stored.mail_attempt_count, 1);
  assert.ok(new Date(stored.next_mail_attempt_at).getTime() > Date.now());
});

test('concurrent attempts atomically claim only one SMTP send', async (t) => {
  const { database, request } = context(t);
  let sends = 0;
  let release;
  const wait = new Promise((resolve) => { release = resolve; });
  const transporter = { async sendMail() { sends += 1; await wait; return {}; } };
  const options = base(database, request.id, transporter);
  const first = attemptMovieRequest(options);
  const second = await attemptMovieRequest(options);
  release();
  const firstResult = await first;
  assert.equal(firstResult.status, 'sent');
  assert.equal(second.claimed, false);
  assert.equal(sends, 1);
});

test('uncertain SMTP outcome is not automatically retried', async (t) => {
  const { database, request } = context(t);
  const result = await attemptMovieRequest(base(database, request.id, {
    async sendMail() { throw Object.assign(new Error('connection lost after DATA'), { command: 'DATA' }); },
  }));
  const stored = repositories.getMovieRequest(database, request.id);
  assert.equal(result.status, 'uncertain');
  assert.equal(stored.mail_status, 'failed');
  assert.equal(stored.mail_attempt_count, 3);
  assert.equal(repositories.listMovieRequestsForMail(database).length, 0);
});
