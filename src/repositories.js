'use strict';

const { transaction } = require('./db');

const nowIso = () => new Date().toISOString();

function syncServices(database, services) {
  return transaction(database, () => {
    const now = nowIso();
    database.prepare('UPDATE services SET visible = 0, updated_at = ?').run(now);

    const upsert = database.prepare(`
      INSERT INTO services (
        id, name, category, icon, color, short_description, description,
        public_url, health_url, action_label, action_href, maintenance,
        visible, is_public, sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        category = excluded.category,
        icon = excluded.icon,
        color = excluded.color,
        short_description = excluded.short_description,
        description = excluded.description,
        public_url = excluded.public_url,
        health_url = excluded.health_url,
        action_label = excluded.action_label,
        action_href = excluded.action_href,
        is_public = excluded.is_public,
        visible = 1,
        sort_order = excluded.sort_order,
        updated_at = excluded.updated_at
    `);

    services.forEach((service, index) => {
      const action = service.action && typeof service.action === 'object' ? service.action : null;
      upsert.run(
        service.id,
        String(service.name || service.id),
        service.category ? String(service.category) : null,
        String(service.icon || '🔗'),
        String(service.color || '#6366f1'),
        String(service.short || ''),
        String(service.description || ''),
        String(service.url || ''),
        String(service.check || ''),
        action ? String(action.label || '') : null,
        action ? String(action.href || '') : null,
        service.public === true ? 1 : 0,
        index,
        now,
        now
      );
    });
  });
}

function listServices(database) {
  return database.prepare(`
    SELECT * FROM services
    WHERE visible = 1
    ORDER BY sort_order, name
  `).all();
}

function getService(database, id) {
  return database.prepare('SELECT * FROM services WHERE id = ? AND visible = 1').get(id);
}

function recordUptime(database, serviceId, online, httpCode, responseMs, error = null) {
  database.prepare(`
    INSERT INTO uptime_checks (
      service_id, online, http_code, response_ms, error, checked_at
    ) VALUES (?, ?, ?, ?, ?, ?)
  `).run(serviceId, online ? 1 : 0, httpCode, responseMs, error, nowIso());
}

function createMovieRequest(database, request) {
  const now = nowIso();
  const result = database.prepare(`
    INSERT INTO movie_requests (
      requester_user_id, requester_email, requester_name, title, year, note,
      ip_hash, request_status, mail_status, mail_error,
      mail_attempt_count, mail_last_attempt_at, mail_sent_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', 'pending', NULL, 0, NULL, NULL, ?, ?)
  `).run(
    request.requesterUserId ?? null,
    request.email ? String(request.email).slice(0, 254) : null,
    request.name ? String(request.name).slice(0, 60) : null,
    String(request.title).slice(0, 120),
    request.year ?? null,
    request.note ? String(request.note).slice(0, 300) : null,
    request.ipHash ? String(request.ipHash).slice(0, 128) : null,
    now,
    now
  );
  return database.prepare('SELECT * FROM movie_requests WHERE id = ?').get(Number(result.lastInsertRowid));
}

function createRateLimitedMovieRequest(database, request, limits) {
  return transaction(database, () => {
    const counts = rateLimitCounts(database, request.ipHash);
    if (counts.perIp >= limits.perIp || counts.global >= limits.global) return null;
    return createMovieRequest(database, request);
  });
}

function claimMovieRequestMail(database, id, now = nowIso()) {
  return database.prepare(`
    UPDATE movie_requests
    SET mail_status = 'sending',
        mail_attempt_count = mail_attempt_count + 1,
        mail_last_attempt_at = ?,
        next_mail_attempt_at = NULL,
        mail_error = NULL,
        updated_at = ?
    WHERE id = ?
      AND mail_status IN ('pending', 'failed')
      AND mail_attempt_count < 3
      AND (next_mail_attempt_at IS NULL OR next_mail_attempt_at <= ?)
    RETURNING *
  `).get(now, now, id, now);
}

function updateMovieMailStatus(database, id, status, error = null, nextAttemptAt = null) {
  const now = nowIso();
  const result = database.prepare(`
    UPDATE movie_requests
    SET mail_status = ?,
        mail_error = ?,
        next_mail_attempt_at = ?,
        mail_sent_at = CASE WHEN ? = 'sent' THEN ? ELSE mail_sent_at END,
        updated_at = ?
    WHERE id = ? AND mail_status = 'sending'
  `).run(status, error ? String(error).slice(0, 1000) : null, nextAttemptAt, status, now, now, id);
  return result.changes > 0;
}

function failMovieMail(database, id, error, attemptCount) {
  const delayMs = Math.min(60 * 60 * 1000, 30_000 * (2 ** Math.max(0, attemptCount - 1)));
  const nextAttemptAt = attemptCount < 3 ? new Date(Date.now() + delayMs).toISOString() : null;
  return updateMovieMailStatus(database, id, 'failed', error, nextAttemptAt);
}

function recoverInterruptedMovieMails(database) {
  const now = nowIso();
  return database.prepare(`
    UPDATE movie_requests
    SET mail_status = 'failed',
      mail_attempt_count = 3,
      mail_error = 'Résultat SMTP incertain après interruption; vérifier avant tout nouvel envoi.',
      next_mail_attempt_at = NULL,
        updated_at = ?
    WHERE mail_status = 'sending'
  `).run(now).changes;
}

function stopAutomaticMovieMailRetries(database, id, error) {
  return database.prepare(`
    UPDATE movie_requests
    SET mail_status = 'failed', mail_attempt_count = 3,
        mail_error = ?, next_mail_attempt_at = NULL, updated_at = ?
    WHERE id = ? AND mail_status = 'sending'
  `).run(String(error).slice(0, 1000), nowIso(), id).changes;
}

function resetMovieMailForManualRetry(database, id) {
  return database.prepare(`
    UPDATE movie_requests
    SET mail_status = 'pending', mail_attempt_count = 0,
        mail_error = NULL, next_mail_attempt_at = NULL, updated_at = ?
    WHERE id = ? AND mail_status = 'failed'
  `).run(nowIso(), id).changes;
}

function getMovieRequest(database, id) {
  return database.prepare('SELECT * FROM movie_requests WHERE id = ?').get(id);
}

function listMovieRequestsForMail(database) {
  return database.prepare(`
    SELECT * FROM movie_requests
    WHERE mail_status IN ('pending', 'failed')
      AND mail_attempt_count < 3
      AND (next_mail_attempt_at IS NULL OR next_mail_attempt_at <= ?)
    ORDER BY created_at ASC
  `).all(nowIso());
}

function listMovieRequests(database, limit = 50, offset = 0, filters = {}) {
  const clauses = [];
  const values = [];
  if (filters.requestStatus) {
    clauses.push('request_status = ?');
    values.push(filters.requestStatus);
  }
  if (filters.mailStatus) {
    clauses.push('mail_status = ?');
    values.push(filters.mailStatus);
  }
  const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
  return database.prepare(`
    SELECT * FROM movie_requests
    ${where}
    ORDER BY created_at DESC
    LIMIT ? OFFSET ?
  `).all(...values, Math.max(1, Math.min(Number(limit) || 50, 100)), Math.max(0, Number(offset) || 0));
}

function countMovieRequests(database, filters = {}) {
  const clauses = [];
  const values = [];
  if (filters.requestStatus) { clauses.push('request_status = ?'); values.push(filters.requestStatus); }
  if (filters.mailStatus) { clauses.push('mail_status = ?'); values.push(filters.mailStatus); }
  return database.prepare(`SELECT count(*) AS total FROM movie_requests ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''}`).get(...values).total;
}

function setMovieRequestStatus(database, id, status) {
  return database.prepare(`
    UPDATE movie_requests
    SET request_status = ?, updated_at = ?
    WHERE id = ?
  `).run(status, nowIso(), id).changes;
}

function createSession(database, session) {
  database.prepare(`
    INSERT INTO sessions (
      id, user_id, csrf_token_hash, expires_at, revoked_at,
      ip_address, user_agent, created_at
    ) VALUES (?, ?, ?, ?, NULL, ?, ?, ?)
  `).run(
    session.id,
    session.userId,
    session.csrfTokenHash,
    session.expiresAt,
    session.ipAddress || null,
    session.userAgent || null,
    nowIso()
  );
}

function getUserByEmail(database, email) {
  return database.prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE').get(email);
}

function getUserById(database, id) {
  return database.prepare('SELECT * FROM users WHERE id = ?').get(id);
}

function createUser(database, user) {
  const now = nowIso();
  const result = database.prepare(`
    INSERT INTO users (
      email, display_name, password_hash, role, active, email_verified, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 1, 1, ?, ?)
  `).run(user.email.trim().toLowerCase(), user.displayName.trim(), user.passwordHash, user.role || 'user', now, now);
  return Number(result.lastInsertRowid);
}

function listUsers(database, limit = 50, offset = 0) {
  return database.prepare(`
    SELECT id, email, display_name, role, active, email_verified, created_at, last_login_at
    FROM users ORDER BY created_at DESC LIMIT ? OFFSET ?
  `).all(Math.max(1, Math.min(Number(limit) || 50, 100)), Math.max(0, Number(offset) || 0));
}

function countActiveAdmins(database) {
  return database.prepare(
    "SELECT count(*) AS total FROM users WHERE role = 'admin' AND active = 1"
  ).get().total;
}

function disableUser(database, id) {
  return database.prepare(`
    UPDATE users SET active = 0, updated_at = ? WHERE id = ?
  `).run(nowIso(), id).changes;
}

function revokeUserSessions(database, userId) {
  return database.prepare(`
    UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL
  `).run(nowIso(), userId).changes;
}

function countAuthFailures(database, identifierHash, since) {
  return database.prepare(`
    SELECT count(*) AS total FROM auth_attempts
    WHERE identifier_hash = ? AND succeeded = 0 AND created_at >= ?
  `).get(identifierHash, since).total;
}

function revokeSession(database, id) {
  return database.prepare(`
    UPDATE sessions SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL
  `).run(nowIso(), id).changes;
}

function getActiveSession(database, id) {
  const now = nowIso();
  return database.prepare(`
    SELECT s.*, u.email, u.display_name, u.role, u.active
    FROM sessions s
    JOIN users u ON u.id = s.user_id
    WHERE s.id = ?
      AND s.revoked_at IS NULL
      AND s.expires_at > ?
      AND u.active = 1
  `).get(id, now);
}

function getServicePermission(database, userId, serviceId) {
  return database.prepare(`
    SELECT permission
    FROM service_permissions
    WHERE user_id = ? AND service_id = ?
  `).get(userId, serviceId);
}

function listServicesForUser(database, userId) {
  return database.prepare(`
    SELECT s.*, p.permission AS user_permission FROM services s
    LEFT JOIN service_permissions p ON p.service_id = s.id AND p.user_id = ?
    WHERE s.visible = 1 AND (s.is_public = 1 OR p.permission IN ('read', 'access', 'manage'))
    ORDER BY s.sort_order, s.name
  `).all(userId);
}

function canAccessService(database, userId, serviceId, role) {
  if (role === 'admin') return true;
  const service = getService(database, serviceId);
  if (!service) return false;
  if (service.is_public === 1) return true;
  const permission = getServicePermission(database, userId, serviceId)?.permission;
  return permission === 'access' || permission === 'manage';
}

function anonymizeLegacyRequestIps(database, key) {
  const rows = database.prepare(`
    SELECT id, ip_address FROM movie_requests
    WHERE ip_address IS NOT NULL AND ip_hash IS NULL
  `).all();
  const update = database.prepare(`
    UPDATE movie_requests SET ip_hash = ?, ip_address = NULL WHERE id = ?
  `);
  const createHmac = require('node:crypto').createHmac;
  return transaction(database, () => {
    for (const row of rows) {
      const digest = createHmac('sha256', key).update(String(row.ip_address)).digest('hex');
      update.run(digest, row.id);
    }
    return rows.length;
  });
}

function rateLimitCounts(database, ipHash, now = Date.now()) {
  const hourAgo = new Date(now - 60 * 60 * 1000).toISOString();
  const dayAgo = new Date(now - 24 * 60 * 60 * 1000).toISOString();
  const perIp = database.prepare(`
    SELECT count(*) AS total FROM movie_requests WHERE ip_hash = ? AND created_at >= ?
  `).get(ipHash, hourAgo).total;
  const global = database.prepare(
    'SELECT count(*) AS total FROM movie_requests WHERE created_at >= ?'
  ).get(dayAgo).total;
  return { perIp, global };
}

function recordAuthAttempt(database, identifierHash, succeeded) {
  database.prepare(`
    INSERT INTO auth_attempts (identifier_hash, succeeded, created_at) VALUES (?, ?, ?)
  `).run(identifierHash, succeeded ? 1 : 0, nowIso());
}

function countRecentAuthFailures(database, identifierHash) {
  const cutoff = new Date(Date.now() - 15 * 60 * 1000).toISOString();
  return database.prepare(`
    SELECT count(*) AS total FROM auth_attempts
    WHERE identifier_hash = ? AND succeeded = 0 AND created_at >= ?
  `).get(identifierHash, cutoff).total;
}

function getOrCreateInternalKey(database, keyName) {
  const existing = getSetting(database, keyName);
  if (existing) return existing.value;
  const crypto = require('node:crypto');
  const value = crypto.randomBytes(32).toString('base64url');
  setSetting(database, keyName, value);
  return value;
}

function redactExpiredPersonalData(database, retentionDays = 365) {
  const cutoff = new Date(Date.now() - retentionDays * 86400000).toISOString();
  const requests = database.prepare(`
    UPDATE movie_requests SET requester_email = NULL, requester_name = NULL,
      note = NULL, ip_hash = NULL, ip_address = NULL, updated_at = ?
    WHERE created_at < ? AND (requester_email IS NOT NULL OR requester_name IS NOT NULL
      OR note IS NOT NULL OR ip_hash IS NOT NULL OR ip_address IS NOT NULL)
  `).run(nowIso(), cutoff).changes;
  const attempts = database.prepare('DELETE FROM auth_attempts WHERE created_at < ?')
    .run(new Date(Date.now() - 86400000).toISOString()).changes;
  return { requests, attempts };
}

function pruneUptimeChecks(database, retentionDays = 90) {
  const cutoff = new Date(Date.now() - retentionDays * 86400000).toISOString();
  return database.prepare('DELETE FROM uptime_checks WHERE checked_at < ?').run(cutoff).changes;
}

function pruneExpiredSessions(database, now = nowIso()) {
  return database.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now).changes;
}

function registerRuntimeInstance(database, id, now = nowIso()) {
  return transaction(database, () => {
    database.prepare('DELETE FROM runtime_instances WHERE heartbeat_at < ?')
      .run(new Date(Date.now() - 120_000).toISOString());
    const maintenance = getSetting(database, 'maintenance_lock');
    const maintenanceUntil = Number(maintenance?.value || 0);
    if (maintenanceUntil > Date.now()) throw new Error('Database is locked for maintenance.');
    if (maintenanceUntil) setMaintenanceLock(database, false);
    const active = database.prepare('SELECT count(*) AS total FROM runtime_instances').get().total;
    if (active > 0) throw new Error('Another Theo Server instance is already using this database.');
    database.prepare(`
      INSERT INTO runtime_instances (id, started_at, heartbeat_at) VALUES (?, ?, ?)
    `).run(id, now, now);
  });
}

function heartbeatRuntimeInstance(database, id, now = nowIso()) {
  return database.prepare('UPDATE runtime_instances SET heartbeat_at = ? WHERE id = ?')
    .run(now, id).changes === 1;
}

function releaseRuntimeInstance(database, id) {
  return database.prepare('DELETE FROM runtime_instances WHERE id = ?').run(id).changes === 1;
}

function setMaintenanceLock(database, enabled) {
  setSetting(database, 'maintenance_lock', enabled ? String(Date.now() + 10 * 60 * 1000) : '0', 'integer');
}

function activeRuntimeInstances(database, since = new Date(Date.now() - 120_000).toISOString()) {
  return database.prepare('SELECT id, heartbeat_at FROM runtime_instances WHERE heartbeat_at >= ?')
    .all(since);
}

function setServicePermission(database, userId, serviceId, permission) {
  if (!['read', 'access', 'manage'].includes(permission)) {
    throw new Error('Permission invalide');
  }
  database.prepare(`
    INSERT INTO service_permissions (user_id, service_id, permission, granted_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(user_id, service_id) DO UPDATE SET
      permission = excluded.permission,
      granted_at = excluded.granted_at
  `).run(userId, serviceId, permission, nowIso());
}

function deleteServicePermission(database, userId, serviceId) {
  return database.prepare('DELETE FROM service_permissions WHERE user_id = ? AND service_id = ?')
    .run(userId, serviceId).changes;
}

function logActivity(database, entry) {
  database.prepare(`
    INSERT INTO activity_logs (
      user_id, actor_ip, action, target_type, target_id, details, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    entry.userId ?? null,
    entry.actorIp ?? null,
    entry.action,
    entry.targetType ?? null,
    entry.targetId ?? null,
    entry.details ? JSON.stringify(entry.details) : null,
    nowIso()
  );
}

function getSetting(database, key) {
  return database.prepare('SELECT * FROM settings WHERE key = ?').get(key);
}

function setSetting(database, key, value, type = 'string') {
  const stored = type === 'json' ? JSON.stringify(value) : String(value);
  database.prepare(`
    INSERT INTO settings (key, value, type, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      type = excluded.type,
      updated_at = excluded.updated_at
  `).run(key, stored, type, nowIso());
}

module.exports = {
  syncServices,
  listServices,
  getService,
  recordUptime,
  createMovieRequest,
  createRateLimitedMovieRequest,
  claimMovieRequestMail,
  updateMovieMailStatus,
  failMovieMail,
  recoverInterruptedMovieMails,
  stopAutomaticMovieMailRetries,
  resetMovieMailForManualRetry,
  getMovieRequest,
  listMovieRequestsForMail,
  listMovieRequests,
  countMovieRequests,
  setMovieRequestStatus,
  createSession,
  getUserByEmail,
  getUserById,
  createUser,
  listUsers,
  countActiveAdmins,
  disableUser,
  revokeUserSessions,
  revokeSession,
  getActiveSession,
  getServicePermission,
  listServicesForUser,
  canAccessService,
  anonymizeLegacyRequestIps,
  setServicePermission,
  deleteServicePermission,
  logActivity,
  getSetting,
  setSetting,
  rateLimitCounts,
  recordAuthAttempt,
  countRecentAuthFailures,
  countAuthFailures,
  getOrCreateInternalKey,
  redactExpiredPersonalData,
  pruneUptimeChecks,
  pruneExpiredSessions,
  registerRuntimeInstance,
  heartbeatRuntimeInstance,
  releaseRuntimeInstance,
  setMaintenanceLock,
  activeRuntimeInstances,
};
