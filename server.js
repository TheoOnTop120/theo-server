'use strict';
const backgroundTimers = [];

const express = require('express');
const nodemailer = require('nodemailer');
const fs = require('fs');
const path = require('path');
const { openDatabase } = require('./src/db');
const { runMigrations } = require('./src/migrations');
const {
  syncServices,
  getService,
  listServices,
  listServicesForUser,
  canAccessService,
  recordUptime,
  createRateLimitedMovieRequest,
  recoverInterruptedMovieMails,
  resetMovieMailForManualRetry,
  setMovieRequestStatus,
  listMovieRequests,
  countMovieRequests,
  logActivity,
  createSession,
  getUserByEmail,
  getUserById,
  createUser,
  listUsers,
  countActiveAdmins,
  disableUser,
  revokeUserSessions,
  getActiveSession,
  setServicePermission,
  deleteServicePermission,
  getOrCreateInternalKey,
  registerRuntimeInstance,
  heartbeatRuntimeInstance,
  releaseRuntimeInstance,
  activeRuntimeInstances,
  recordAuthAttempt,
  countAuthFailures,
  redactExpiredPersonalData,
  pruneUptimeChecks,
  pruneExpiredSessions,
  anonymizeLegacyRequestIps,
} = require('./src/repositories');
const {
  SESSION_COOKIE,
  requireSession,
  requireCsrf,
  requireAdmin,
  requireSameOrigin,
  requireServicePermission,
  setSessionCookie,
  clearSessionCookie,
  generateOpaqueToken,
  hashToken,
  csrfTokenForSession,
  parseCookies,
  hashPassword,
  verifyPassword,
  dummyPasswordHash,
} = require('./src/auth');
const crypto = require('node:crypto');
const {
  attemptMovieRequest: sendMovieMail,
  processPendingMovieRequests: processMailQueue,
} = require('./src/movie-mail');

// ---------------------------------------------------------------- configuration
const PORT = Number(process.env.PORT) || 3000;
const SERVICES_FILE = process.env.SERVICES_FILE || path.join(__dirname, 'config', 'services.json');
const CHECK_INTERVAL_MS = (Number(process.env.CHECK_INTERVAL_SECONDS) || 60) * 1000;
const CHECK_TIMEOUT_MS = 4000;
const SQLITE_PATH = process.env.SQLITE_PATH || path.join(__dirname, 'data', 'theo-server.sqlite');

const MAIL_DRY_RUN = process.env.MAIL_DRY_RUN === '1';
const SMTP_HOST = process.env.SMTP_HOST || 'smtp.gmail.com';
const SMTP_PORT = Number(process.env.SMTP_PORT) || 465;
const SMTP_USER = process.env.SMTP_USER || '';
const SMTP_PASS = process.env.SMTP_PASS || '';
const MAIL_TO = (process.env.MAIL_TO || SMTP_USER || (MAIL_DRY_RUN ? 'dry-run@example.invalid' : ''))
  .split(',').map((s) => s.trim()).filter(Boolean);
const MAIL_FROM = process.env.MAIL_FROM || SMTP_USER;

const LIMIT_PER_IP = 3;                 // demandes par IP et par heure
const LIMIT_GLOBAL = 40;                // demandes par jour pour tout le site
const MIN_FILL_TIME_MS = 2500;          // un humain met plus de 2,5 s à remplir le formulaire

// ---------------------------------------------------------------- services
let siteConfig = { siteName: 'Theo Server', tagline: '', services: [] };
const statuses = new Map(); // id -> { online, code, ms, checkedAt }
const database = openDatabase(SQLITE_PATH);
runMigrations(database, path.join(__dirname, 'migrations'));
const runtimeInstanceId = generateOpaqueToken(24);
registerRuntimeInstance(database, runtimeInstanceId);
const internalHmacKey = getOrCreateInternalKey(database, 'internal.hmac_key');
anonymizeLegacyRequestIps(database, internalHmacKey);

function loadServices() {
  try {
    const raw = JSON.parse(fs.readFileSync(SERVICES_FILE, 'utf8'));
    if (!raw || !Array.isArray(raw.services)) throw new Error('"services" doit être une liste');
    const seen = new Set();
    const services = [];
    for (const s of raw.services) {
      if (!s || typeof s.id !== 'string' || !/^[a-z0-9-]+$/i.test(s.id)) {
        throw new Error('chaque service a besoin d\'un "id" (lettres, chiffres, tirets)');
      }
      if (seen.has(s.id)) throw new Error(`id en double : ${s.id}`);
      seen.add(s.id);
      services.push(s);
    }
    const nextConfig = {
      siteName: String(raw.siteName || 'Theo Server'),
      tagline: String(raw.tagline || ''),
      services,
    };
    syncServices(database, services);
    siteConfig = nextConfig;
    return true;
  } catch (err) {
    console.error(`[services] ${SERVICES_FILE} illisible, ancienne version conservée : ${err.message}`);
    return false;
  }
}

function publicService(s, { includeUrl = true } = {}) {
  const st = statuses.get(s.id);
  const color = typeof s.color === 'string' && /^#[0-9a-f]{3,8}$/i.test(s.color) ? s.color : '#6366f1';
  const action = s.action && typeof s.action.label === 'string' && typeof s.action.href === 'string'
    ? { label: s.action.label, href: s.action.href } : null;
  return {
    id: s.id,
    name: String(s.name || s.id),
    icon: String(s.icon || '🔗'),
    color,
    short: String(s.short || ''),
    description: String(s.description || ''),
    url: includeUrl ? String(s.url || '') : '',
    action: includeUrl ? action : null,
    status: st
      ? { online: st.online, ms: st.ms, checkedAt: st.checkedAt }
      : { online: null, ms: null, checkedAt: null },
  };
}

async function checkOne(s) {
  if (!s.check) return; // pas de test configuré : état inconnu
  const started = Date.now();
  let online;
  let code;
  let ms;
  let checkedAt;
  let errorText = null;
  try {
    const res = await fetch(s.check, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      headers: { 'user-agent': 'theo-server-status/1.0' },
    });
    // Toute réponse HTTP < 500 (même 401 ou une redirection vers la connexion) = le service tourne.
    checkedAt = new Date().toISOString();
    ms = Date.now() - started;
    code = res.status;
    online = res.status < 500 && res.status !== 404 && res.status !== 410 && res.status !== 422;
    res.body?.cancel().catch(() => {});
  } catch (error) {
    checkedAt = new Date().toISOString();
    online = false;
    code = 0;
    ms = null;
    errorText = error.message ? String(error.message).slice(0, 500) : null;
  }
  statuses.set(s.id, { online, code, ms, checkedAt });
  try { recordUptime(database, s.id, online, code, ms, errorText); }
  catch (error) { console.error('[uptime] record failed:', error.message); }
}

async function checkAll() {
  loadServices(); // recharge le fichier : pas besoin de redémarrer après une modification
  const ids = new Set(siteConfig.services.map((s) => s.id));
  for (const id of statuses.keys()) if (!ids.has(id)) statuses.delete(id);
  await Promise.all(siteConfig.services.map(checkOne));
}

// ---------------------------------------------------------------- mail
let transporter = null;
if (MAIL_DRY_RUN) {
  transporter = nodemailer.createTransport({ jsonTransport: true });
} else if (SMTP_USER && SMTP_PASS) {
  transporter = nodemailer.createTransport({
    host: SMTP_HOST,
    port: SMTP_PORT,
    secure: SMTP_PORT === 465,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
  });
}

let mailWorkerRunning = false;

function attemptMovieRequest(id) {
  return sendMovieMail({
    database,
    requestId: id,
    transporter,
    mailTo: MAIL_TO,
    mailFrom: MAIL_FROM,
    siteName: siteConfig.siteName,
    dryRun: MAIL_DRY_RUN,
  });
}

async function processPendingMovieRequests() {
  if (mailWorkerRunning) return;
  mailWorkerRunning = true;
  try {
    await processMailQueue({ database, transporter, mailTo: MAIL_TO, mailFrom: MAIL_FROM, siteName: siteConfig.siteName, dryRun: MAIL_DRY_RUN });
  } finally {
    mailWorkerRunning = false;
  }
}

// ---------------------------------------------------------------- privacy / request helpers
function hashClientIp(ip) {
  return crypto.createHmac('sha256', internalHmacKey).update(String(ip || 'unknown')).digest('hex');
}

const asyncHandler = (handler) => (req, res, next) => {
  Promise.resolve(handler(req, res, next)).catch(next);
};

function sendPublicServices(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const services = siteConfig.services.filter((service) => {
    const persisted = getService(database, service.id);
    return persisted?.is_public === 1;
  });
  res.json({ siteName: siteConfig.siteName, tagline: siteConfig.tagline, services: services.map(publicService) });
}

function requireServiceRead(req, res, next) {
  const service = getService(database, req.params.id);
  if (!service) return res.status(404).json({ error: 'Service introuvable' });
  if (service.is_public === 1) { req.canLaunchService = true; return next(); }
  return requireSession(database)(req, res, () => {
    if (req.user.role === 'admin') { req.canLaunchService = true; return next(); }
    return requireServicePermission(database, 'read')(req, res, () => {
      req.canLaunchService = canAccessService(database, req.user.id, service.id, req.user.role);
      next();
    });
  });
}

const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

// ---------------------------------------------------------------- app
const app = express();
const sseClients = new Set();

function broadcastSse(event, data) {
  const message = `id: ${data && data.id ? data.id : Date.now()}\nevent: ${event}\ndata: ${JSON.stringify(data || {})}\n\n`;
  for (const client of [...sseClients]) {
    const session = getActiveSession(database, client.sessionId);
    if (!session || session.role !== 'admin' || session.active !== 1) { closeSseClients((c) => c === client); continue; }
    try { client.res.write(message); }
    catch (error) { sseClients.delete(client); try { client.res.end(); } catch {} }
  }
}

function closeSseClients(predicate) {
  for (const client of [...sseClients]) {
    if (!predicate || predicate(client)) {
      try { if (client.heartbeat) clearInterval(client.heartbeat); } catch {}
      sseClients.delete(client);
      try { client.res.end(); } catch {}
    }
  }
}
function closeSseClientsForUser(userId) {
  closeSseClients((client) => client.userId === userId);
}

app.disable('x-powered-by');
app.set('trust proxy', process.env.TRUST_PROXY || false);

app.use((req, res, next) => {
  req.id = crypto.randomUUID();
  res.setHeader('X-Request-Id', req.id);
  next();
});

app.use((req, res, next) => {
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; " +
    "base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  next();
});

app.use(express.json({ limit: '10kb' }));

app.get('/api/health', (req, res) => res.json({ ok: true }));

app.post('/api/auth/login', requireSameOrigin, asyncHandler(async (req, res) => {
  const email = clean(req.body?.email, 254).toLowerCase();
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || password.length > 1024) {
    return res.status(400).json({ error: 'Identifiants invalides.' });
  }

  const identities = [email, req.ip || 'unknown'].map((value) => crypto.createHmac('sha256', internalHmacKey)
    .update(value).digest('hex'));
  const cutoff = new Date(Date.now() - 15 * 60 * 1000).toISOString();
  if (identities.some((identity) => countAuthFailures(database, identity, cutoff) >= 8)) {
    return res.status(429).json({ error: 'Trop de tentatives. Réessaie plus tard.' });
  }

  const user = getUserByEmail(database, email);
  const storedHash = user?.password_hash || await dummyPasswordHash;
  const passwordMatches = await verifyPassword(password, storedHash);
  const valid = Boolean(user?.active && passwordMatches);
  for (const identity of identities) recordAuthAttempt(database, identity, valid);
  if (!valid) return res.status(401).json({ error: 'Identifiants invalides.' });

  const sessionToken = generateOpaqueToken();
  const csrfToken = csrfTokenForSession(sessionToken);
  const expiresAt = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString();
  createSession(database, {
    id: hashToken(sessionToken),
    userId: user.id,
    csrfTokenHash: hashToken(csrfToken),
    expiresAt,
    ipAddress: null,
    userAgent: req.get('user-agent')?.slice(0, 300),
  });
  setSessionCookie(res, sessionToken);
  logActivity(database, { userId: user.id, action: 'login' });
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, csrfToken, user: { id: user.id, email: user.email, displayName: user.display_name, role: user.role } });
}));

app.get('/api/auth/me', requireSession(database), (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const sessionToken = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  res.json({ user: req.user, csrfToken: csrfTokenForSession(sessionToken) });
});

app.post('/api/auth/logout', requireSession(database), requireCsrf(), (req, res) => {
  const { revokeSession } = require('./src/repositories');
  revokeSession(database, req.session.id);
  closeSseClientsForUser(req.user.id);
  clearSessionCookie(res);
  logActivity(database, { userId: req.user.id, action: 'logout' });
  res.json({ ok: true });
});

app.get('/api/services', (req, res) => {
  return sendPublicServices(req, res);
});

app.get('/api/services/authorized', requireSession(database), (req, res) => {
  const authorized = req.user.role === 'admin'
    ? listServices(database)
    : listServicesForUser(database, req.user.id);
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    siteName: siteConfig.siteName,
    tagline: siteConfig.tagline,
    services: authorized.map((persisted) => {
      const source = siteConfig.services.find((service) => service.id === persisted.id);
      return source && publicService(source, {
        includeUrl: req.user.role === 'admin' || persisted.is_public === 1
          || ['access', 'manage'].includes(persisted.user_permission),
      });
    }).filter(Boolean),
  });
});

app.get('/api/services/:id', requireServiceRead, (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const s = siteConfig.services.find((x) => x.id === req.params.id);
  if (!s) return res.status(404).json({ error: 'Service introuvable' });
  res.json({ siteName: siteConfig.siteName, service: publicService(s, { includeUrl: req.canLaunchService }) });
});

app.get('/api/admin/movie-requests', requireSession(database), requireAdmin, (req, res) => {
  const requestStatus = req.query.requestStatus ? String(req.query.requestStatus) : null;
  const mailStatus = req.query.mailStatus ? String(req.query.mailStatus) : null;
  const allowedRequest = ['pending', 'approved', 'rejected', 'added'];
  const allowedMail = ['pending', 'sending', 'sent', 'failed', 'cancelled'];
  if ((requestStatus && !allowedRequest.includes(requestStatus)) || (mailStatus && !allowedMail.includes(mailStatus))) {
    return res.status(400).json({ error: 'Filtre invalide.' });
  }
  const limit = Math.max(1, Math.min(Number(req.query.limit) || 50, 100));
  const offset = Math.max(0, Number(req.query.offset) || 0);
  const filters = { requestStatus, mailStatus };
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    requests: listMovieRequests(database, limit, offset, filters).map((request) => ({
      id: request.id,
      requester_user_id: request.requester_user_id,
      requester_email: request.requester_email,
      requester_name: request.requester_name,
      title: request.title,
      year: request.year,
      note: request.note,
      request_status: request.request_status,
      mail_status: request.mail_status,
      mail_error: request.mail_error,
      mail_attempt_count: request.mail_attempt_count,
      mail_sent_at: request.mail_sent_at,
      created_at: request.created_at,
      updated_at: request.updated_at,
    })),
    total: countMovieRequests(database, filters),
    limit,
    offset,
  });
});

app.get('/api/admin/movie-requests/stats', requireSession(database), requireAdmin, (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const statuses = ['pending', 'approved', 'rejected', 'added'];
  const counts = {};
  for (const status of statuses) counts[status] = countMovieRequests(database, { requestStatus: status });
  res.json({
    total: countMovieRequests(database),
    pending: counts.pending,
    approved: counts.approved,
    rejected: counts.rejected,
    added: counts.added,
  });
});

app.get('/api/admin/movie-requests/events', requireSession(database), requireAdmin, (req, res) => {
  // EventSource cannot send custom headers; the session cookie (HttpOnly, Secure, SameSite)
  // and the admin check above are the security boundary for this stream.
  if (req.headers.origin && req.headers.origin !== `${req.protocol}://${req.get('host')}`) {
    // Allow same-origin only; EventSource sends Origin in browsers.
    const originHost = (() => { try { return new URL(req.headers.origin).host; } catch { return null; } })();
    if (originHost !== req.get('host')) return res.status(403).end();
  }
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  const client = { res, userId: req.user.id, sessionId: req.session.id, heartbeat: null };
  sseClients.add(client);
  res.write(': connected\n\n');

  client.heartbeat = setInterval(() => {
    try {
      const session = getActiveSession(database, client.sessionId);
      if (!session || session.role !== 'admin' || session.active !== 1) { cleanup(); return; }
      res.write(': ping\n\n');
    }
    catch (error) { cleanup(); }
  }, 15000);

  let cleaned = false;
  function cleanup() {
    if (cleaned) return;
    cleaned = true;
    if (client.heartbeat) clearInterval(client.heartbeat);
    sseClients.delete(client);
    try { res.end(); } catch {}
  }
  req.on('close', cleanup);
  req.on('error', cleanup);
});

app.get('/api/admin/users', requireSession(database), requireAdmin, (req, res) => {
  const limit = Math.max(1, Math.min(Number(req.query.limit) || 50, 100));
  const offset = Math.max(0, Number(req.query.offset) || 0);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ users: listUsers(database, limit, offset), limit, offset });
});

app.post('/api/admin/movie-requests/:id/status', requireSession(database), requireCsrf(), requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  const status = String(req.body?.status || '');
  if (!Number.isSafeInteger(id) || !['pending', 'approved', 'rejected', 'added'].includes(status)) {
    return res.status(400).json({ error: 'Statut invalide.' });
  }
  const result = setMovieRequestStatus(database, id, status);
  if (!result) return res.status(404).json({ error: 'Demande introuvable.' });
  logActivity(database, { userId: req.user.id, action: 'movie_request_status_changed', targetType: 'movie_request', targetId: String(id) });
  broadcastSse('movie-request-updated', { id, status });
  res.json({ ok: true });
});

app.post('/api/admin/movie-requests/:id/retry-mail', requireSession(database), requireCsrf(), requireAdmin, asyncHandler(async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || resetMovieMailForManualRetry(database, id) !== 1) {
    return res.status(409).json({ error: 'Cette demande ne peut pas être remise en file.' });
  }
  const sent = await attemptMovieRequest(id);
  logActivity(database, { userId: req.user.id, action: 'movie_mail_retried', targetType: 'movie_request', targetId: String(id) });
  res.status(202).json({ ok: true, mailStatus: sent.ok ? 'sent' : sent.status === 'uncertain' ? 'uncertain' : 'failed' });
}));

app.post('/api/admin/users', requireSession(database), requireCsrf(), requireAdmin, asyncHandler(async (req, res) => {
  const email = clean(req.body?.email, 254).toLowerCase();
  const displayName = clean(req.body?.displayName, 80);
  const password = typeof req.body?.password === 'string' ? req.body.password : '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || displayName.length < 1) {
    return res.status(400).json({ error: 'Profil utilisateur invalide.' });
  }
  if (getUserByEmail(database, email)) return res.status(409).json({ error: 'Cette adresse est déjà utilisée.' });
  const userId = createUser(database, { email, displayName, passwordHash: await hashPassword(password), role: 'user' });
  logActivity(database, { userId: req.user.id, action: 'user_created', targetType: 'user', targetId: String(userId) });
  res.status(201).json({ user: { id: userId, email, displayName, role: 'user' } });
}));

app.post('/api/admin/users/:id/disable', requireSession(database), requireCsrf(), requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id === req.user.id) return res.status(400).json({ error: 'Utilisateur invalide.' });
  const target = getUserById(database, id);
  if (!target) return res.status(404).json({ error: 'Utilisateur introuvable.' });
  if (target.role === 'admin' && countActiveAdmins(database) <= 1) return res.status(409).json({ error: 'Le dernier administrateur ne peut pas être désactivé.' });
  disableUser(database, id);
  revokeUserSessions(database, id);
  closeSseClientsForUser(id);
  logActivity(database, { userId: req.user.id, action: 'user_disabled', targetType: 'user', targetId: String(id) });
  res.json({ ok: true });
});

app.post('/api/admin/services/:id/permissions', requireSession(database), requireCsrf(), requireAdmin, (req, res) => {
  const userId = Number(req.body?.userId);
  const permission = String(req.body?.permission || '');
  if (!Number.isSafeInteger(userId) || !getUserById(database, userId)) return res.status(400).json({ error: 'Utilisateur invalide.' });
  if (!getService(database, req.params.id)) return res.status(404).json({ error: 'Service introuvable.' });
  if (permission === 'none') deleteServicePermission(database, userId, req.params.id);
  else setServicePermission(database, userId, req.params.id, permission);
  logActivity(database, { userId: req.user.id, action: 'service_permission_changed', targetType: 'service', targetId: req.params.id });
  res.json({ ok: true });
});

app.post('/api/demande', asyncHandler(async (req, res) => {
  const body = req.body || {};

  // Pièges à robots : champ caché rempli, ou formulaire envoyé trop vite -> on fait semblant que c'est passé.
  const tooFast = Date.now() - Number(body.openedAt || 0) < MIN_FILL_TIME_MS;
  if (clean(body.website, 100) || tooFast) return res.json({ ok: true });

  const title = clean(body.title, 120);
  const year = clean(body.year, 4);
  const who = clean(body.name, 60);
  const email = clean(body.email, 254);
  const note = clean(body.note, 300);

  if (title.length < 2) return res.status(400).json({ error: 'Indique le titre du film.' });
  if (year && !(/^\d{4}$/.test(year) && +year >= 1888 && +year <= new Date().getFullYear() + 2)) {
    return res.status(400).json({ error: 'L\'année doit contenir 4 chiffres (ex. 1999).' });
  }
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Adresse e-mail invalide.' });
  }

  const ipHash = hashClientIp(req.ip || 'unknown');
  const request = createRateLimitedMovieRequest(database, {
    requesterUserId: null,
    email: email || null,
    name: who || null,
    title,
    year: year ? Number(year) : null,
    note: note || null,
    ipHash,
  }, { perIp: LIMIT_PER_IP, global: LIMIT_GLOBAL });
  if (!request) return res.status(429).json({ error: 'Trop de demandes pour le moment. Réessaie plus tard.' });

  logActivity(database, {
    action: 'movie_request_created',
    targetType: 'movie_request',
    targetId: String(request.id),
  });

  broadcastSse('movie-request-created', {
    id: request.id,
    title: request.title,
    createdAt: request.created_at,
  });

  const sent = await attemptMovieRequest(request.id);
  res.setHeader('Cache-Control', 'no-store');
  return res.status(202).json({
    ok: true,
    stored: true,
    mailStatus: sent.ok ? 'sent' : sent.status === 'uncertain' ? 'uncertain' : sent.claimed ? 'failed' : 'pending',
    message: sent.ok
      ? 'Demande enregistrée et notification envoyée.'
      : 'Demande enregistrée. La notification sera retentée ou examinée par un administrateur.',
  });
}));

// Pages
const pub = path.join(__dirname, 'public');
app.use(express.static(pub, { extensions: ['html'], index: 'index.html' }));
app.get('/service/:id', (req, res, next) => {
  const persisted = getService(database, req.params.id);
  if (!persisted) return res.status(404).sendFile(path.join(pub, '404.html'));
  if (persisted.is_public === 1) return res.sendFile(path.join(pub, 'service.html'));
  if (!parseCookies(req.headers.cookie)[SESSION_COOKIE]) return res.redirect(302, '/connexion');
  return requireSession(database)(req, res, () => requireServicePermission(database, 'read')(
    req, res, () => res.sendFile(path.join(pub, 'service.html'))
  ));
});
app.get('/demande', (req, res) => res.sendFile(path.join(pub, 'demande.html')));

app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Introuvable' });
  res.status(404).sendFile(path.join(pub, '404.html'));
});
app.use((err, req, res, next) => { // JSON invalide, corps trop gros...
  if (res.headersSent) return next(err);
  const status = Number.isInteger(err?.status)
    ? err.status
    : (err?.type === 'entity.too.large' ? 413 : 500);
  const requestId = req?.id || '-';
  const logPayload = {
    ts: new Date().toISOString(),
    level: status >= 500 ? 'error' : 'warn',
    type: err?.name || 'Error',
    status,
    requestId,
    method: req?.method,
    path: req?.originalUrl,
    message: String(err?.message || err || '').slice(0, 500),
  };
  if (status >= 500) console.error(JSON.stringify(logPayload));
  else console.warn(JSON.stringify(logPayload));
  const message = status >= 500 ? 'Erreur interne.' : 'Requête invalide.';
  res.status(status).json({ error: message });
});

// ---------------------------------------------------------------- démarrage
loadServices();
checkAll();
setImmediate(() => {
  try {
    redactExpiredPersonalData(database, 365);
    pruneUptimeChecks(database, 90);
    pruneExpiredSessions(database);
  } catch (error) { console.error('[privacy] startup cleanup failed:', error.message); }
});
backgroundTimers.push(setInterval(checkAll, CHECK_INTERVAL_MS).unref());

const httpServer = app.listen(PORT, '0.0.0.0', () => {
  console.log(`Theo Server à l'écoute sur le port ${PORT} — ${siteConfig.services.length} service(s)`);
  console.log(transporter
    ? (MAIL_DRY_RUN ? '[mail] mode test : aucun mail réel envoyé' : `[mail] SMTP configured (${SMTP_HOST}:${SMTP_PORT})`)
    : '[mail] SMTP non configuré : les demandes de films seront refusées');
  recoverInterruptedMovieMails(database);
  setImmediate(() => { processPendingMovieRequests().catch((error) => console.error('[mail] reprise interrompue :', error.message)); });
});

httpServer.timeout = 0;
httpServer.keepAliveTimeout = 120000;
httpServer.headersTimeout = 125000;

backgroundTimers.push(setInterval(() => {
  try {
    if (!heartbeatRuntimeInstance(database, runtimeInstanceId)) {
      console.error('[runtime] database lease lost; stopping');
      process.exit(1);
    }
  } catch (error) {
    console.error('[runtime] database lease heartbeat failed:', error.message);
    process.exit(1);
  }
}, 20 * 1000).unref());

let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[shutdown] signal ${signal} received; stopping gracefully`);
    for (const timer of backgroundTimers) { try { clearInterval(timer); } catch {} }
    closeAllSseClients();
    try { httpServer.closeIdleConnections?.(); } catch {}

    const forceTimer = setTimeout(() => {
      console.error('[shutdown] forced exit after timeout');
      try { httpServer.closeAllConnections?.(); } catch {}
      try { releaseRuntimeInstance(database, runtimeInstanceId); } catch {}
      try { database.close(); } catch {}
      process.exit(1);
    }, 10_000);
    forceTimer.unref();

    httpServer.close(() => {
      clearTimeout(forceTimer);
      try { releaseRuntimeInstance(database, runtimeInstanceId); } finally { try { database.close(); } catch {} }
      process.exit(0);
    });
  });
}

function closeAllSseClients() {
  closeSseClients();
}

backgroundTimers.push(setInterval(() => {
  processPendingMovieRequests().catch((error) => console.error('[mail] worker failure:', error.message));
}, 30 * 1000).unref());

backgroundTimers.push(setInterval(() => {
  try {
    redactExpiredPersonalData(database, 365);
    pruneUptimeChecks(database, 90);
    pruneExpiredSessions(database);
  }
  catch (error) { console.error('[privacy] retention cleanup failed:', error.message); }
}, 24 * 60 * 60 * 1000).unref());

process.on('uncaughtException', (error) => {
  console.error(JSON.stringify({ ts: new Date().toISOString(), level: 'fatal', type: 'uncaughtException', message: String(error?.message || error).slice(0, 500) }));
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  console.error(JSON.stringify({ ts: new Date().toISOString(), level: 'error', type: 'unhandledRejection', message: String(reason?.message || reason).slice(0, 500) }));
  process.exit(1);
});
