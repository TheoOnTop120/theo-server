'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { openDatabase, transaction } = require('../src/db');
const { runMigrations, migrationStatus } = require('../src/migrations');
const repositories = require('../src/repositories');

function createTestDatabase() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'theo-server-'));
  const databasePath = path.join(directory, 'test.sqlite');
  const database = openDatabase(databasePath);
  runMigrations(database, path.join(__dirname, '..', 'migrations'));
  return { directory, databasePath, database };
}

function cleanup(context) {
  context.database.close();
  fs.rmSync(context.directory, { recursive: true, force: true });
}

test('migrations are applied once and checksum is stable', (t) => {
  const context = createTestDatabase();
  t.after(() => cleanup(context));

  assert.equal(runMigrations(context.database, path.join(__dirname, '..', 'migrations')).appliedCount, 0);
  assert.equal(migrationStatus(context.database).length, 3);
});

test('migration checksum changes and gaps are rejected', (t) => {
  const context = createTestDatabase();
  const altered = fs.mkdtempSync(path.join(os.tmpdir(), 'theo-migrations-'));
  t.after(() => { cleanup(context); fs.rmSync(altered, { recursive: true, force: true }); });
  const source = path.join(__dirname, '..', 'migrations');
  for (const name of fs.readdirSync(source)) fs.copyFileSync(path.join(source, name), path.join(altered, name));
  fs.appendFileSync(path.join(altered, '001_initial.sql'), '\n-- changed after apply\n');
  assert.throws(() => runMigrations(context.database, altered), /checksum mismatch/i);

  const gapped = fs.mkdtempSync(path.join(os.tmpdir(), 'theo-gap-'));
  t.after(() => fs.rmSync(gapped, { recursive: true, force: true }));
  fs.writeFileSync(path.join(gapped, '001_first.sql'), 'CREATE TABLE first_table (id INTEGER);');
  fs.writeFileSync(path.join(gapped, '003_third.sql'), 'CREATE TABLE third_table (id INTEGER);');
  assert.throws(() => runMigrations(context.database, gapped), /contiguous/i);
});

test('CRUD, rollback and foreign keys work', (t) => {
  const context = createTestDatabase();
  t.after(() => cleanup(context));

  const now = new Date().toISOString();
  context.database.prepare(`
    INSERT INTO users (email, display_name, password_hash, role, active, email_verified, created_at, updated_at)
    VALUES (?, ?, NULL, 'user', 1, 0, ?, ?)
  `).run('test@example.com', 'Test', now, now);

  const user = context.database.prepare('SELECT * FROM users WHERE email = ?').get('test@example.com');
  assert.equal(user.display_name, 'Test');

  context.database.prepare('UPDATE users SET display_name = ? WHERE id = ?').run('Updated', user.id);
  assert.equal(context.database.prepare('SELECT display_name FROM users WHERE id = ?').get(user.id).display_name, 'Updated');

  transaction(context.database, () => {
    context.database.prepare('INSERT INTO users (email, display_name, role, active, email_verified, created_at, updated_at) VALUES (?, ?, ?, 1, 0, ?, ?)')
      .run('rollback@example.com', 'Rollback', 'user', now, now);
  });

  assert.throws(() => {
    transaction(context.database, () => {
      context.database.prepare('INSERT INTO users (email, display_name, role, active, email_verified, created_at, updated_at) VALUES (?, ?, ?, 1, 0, ?, ?)')
        .run('rollback@example.com', 'Rollback', 'user', now, now);
      throw new Error('force rollback');
    });
  });
  assert.equal(context.database.prepare("SELECT count(*) AS n FROM users WHERE email = 'rollback@example.com'").get().n, 1);

  context.database.prepare(`
    INSERT INTO services (id, name, visible, is_public, sort_order, created_at, updated_at)
    VALUES ('test', 'Test', 1, 1, 0, ?, ?)
  `).run(now, now);

  assert.throws(() => {
    context.database.prepare(`
      INSERT INTO service_permissions (user_id, service_id, permission, granted_at)
      VALUES (?, 'missing', 'access', ?)
    `).run(999999, now);
  });

  context.database.prepare('DELETE FROM users WHERE id = ?').run(user.id);
  assert.equal(context.database.prepare('SELECT count(*) AS n FROM users').get().n, 1);
});

test('WAL and reopen preserve repository data', (t) => {
  const context = createTestDatabase();
  t.after(() => cleanup(context));

  const mode = context.database.prepare('PRAGMA journal_mode').get().journal_mode;
  assert.equal(mode.toLowerCase(), 'wal');

  repositories.syncServices(context.database, [{
    id: 'jellyfin', name: 'Jellyfin', icon: 'J', color: '#000000', short: 'Films',
    description: 'Médiathèque', url: 'https://example.invalid', check: '', action: null,
  }]);
  const service = repositories.getService(context.database, 'jellyfin');
  assert.equal(service.name, 'Jellyfin');

  context.database.close();
  const reopened = openDatabase(context.databasePath);
  context.database = reopened;
  assert.equal(repositories.getService(reopened, 'jellyfin').short_description, 'Films');
});

test('movie request and mail status are independent', (t) => {
  const context = createTestDatabase();
  t.after(() => cleanup(context));

  const request = repositories.createMovieRequest(context.database, {
    requesterUserId: null,
    email: 'requester@example.com',
    name: 'Theo',
    title: 'Interstellar',
    year: 2014,
    note: 'Version UHD',
    ipHash: 'opaque-ip-hash',
  });

  assert.equal(request.request_status, 'pending');
  assert.equal(request.mail_status, 'pending');
  assert.ok(repositories.claimMovieRequestMail(context.database, request.id));
  repositories.updateMovieMailStatus(context.database, request.id, 'sent', null);

  const updated = repositories.listMovieRequests(context.database, 10)[0];
  assert.equal(updated.request_status, 'pending');
  assert.equal(updated.mail_status, 'sent');
  assert.equal(updated.mail_attempt_count, 1);

  assert.equal(repositories.setMovieRequestStatus(context.database, request.id, 'added'), 1);
  assert.equal(repositories.listMovieRequests(context.database, 10)[0].request_status, 'added');
});

test('services JSON are imported into SQLite', (t) => {
  const context = createTestDatabase();
  t.after(() => cleanup(context));

  const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'config', 'services.json'), 'utf8'));
  repositories.syncServices(context.database, raw.services);

  const services = repositories.listServices(context.database);
  assert.equal(services.length, raw.services.length);
  assert.equal(services.find((service) => service.id === 'jellyfin').name, 'Jellyfin');
  assert.equal(services.find((service) => service.id === 'chromium').public_url.includes('chrome.'), true);
});

test('interrupted mail sends recover without duplicates', (t) => {
  const context = createTestDatabase();
  t.after(() => cleanup(context));

  const request = repositories.createMovieRequest(context.database, {
    email: null,
    name: null,
    title: 'Interruption test',
    year: null,
    note: null,
    ipHash: 'opaque-ip-hash',
  });
  assert.ok(repositories.claimMovieRequestMail(context.database, request.id));

  assert.equal(repositories.recoverInterruptedMovieMails(context.database), 1);
  assert.equal(repositories.getMovieRequest(context.database, request.id).mail_status, 'failed');
  assert.equal(repositories.listMovieRequestsForMail(context.database).length, 0);
  assert.equal(repositories.recoverInterruptedMovieMails(context.database), 0);
  assert.equal(repositories.listMovieRequestsForMail(context.database).length, 0);
});

test('service permissions reject unknown permissions', (t) => {
  const context = createTestDatabase();
  t.after(() => cleanup(context));

  assert.throws(() => repositories.setServicePermission(context.database, 1, 'jellyfin', 'owner'));
});

test('persistent rate limits count failed SMTP requests atomically', (t) => {
  const context = createTestDatabase();
  t.after(() => cleanup(context));
  const limits = { perIp: 2, global: 3 };
  const makeRequest = (title) => ({ title, name: null, email: null, year: null, note: null, ipHash: 'ip-hash' });

  assert.ok(repositories.createRateLimitedMovieRequest(context.database, makeRequest('one'), limits));
  assert.ok(repositories.createRateLimitedMovieRequest(context.database, makeRequest('two'), limits));
  assert.equal(repositories.createRateLimitedMovieRequest(context.database, makeRequest('three'), limits), null);
  assert.equal(context.database.prepare('SELECT count(*) AS total FROM movie_requests').get().total, 2);
});

test('legacy IPs are pseudonymized without deleting requests', (t) => {
  const context = createTestDatabase();
  t.after(() => cleanup(context));
  const request = repositories.createMovieRequest(context.database, {
    title: 'Legacy', name: null, email: null, year: null, note: null,
  });
  context.database.prepare('UPDATE movie_requests SET ip_address = ? WHERE id = ?').run('203.0.113.42', request.id);
  assert.equal(repositories.anonymizeLegacyRequestIps(context.database, 'test-hmac-key'), 1);
  const stored = repositories.getMovieRequest(context.database, request.id);
  assert.equal(stored.ip_address, null);
  assert.match(stored.ip_hash, /^[a-f0-9]{64}$/);
  assert.equal(stored.title, 'Legacy');
});
