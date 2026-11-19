'use strict';

const express = require('express');
const nodemailer = require('nodemailer');
const fs = require('fs');
const path = require('path');

// ---------------------------------------------------------------- configuration
const PORT = Number(process.env.PORT) || 3000;
const SERVICES_FILE = process.env.SERVICES_FILE || path.join(__dirname, 'config', 'services.json');
const CHECK_INTERVAL_MS = (Number(process.env.CHECK_INTERVAL_SECONDS) || 60) * 1000;
const CHECK_TIMEOUT_MS = 4000;

const MAIL_DRY_RUN = process.env.MAIL_DRY_RUN === '1';
const SMTP_HOST = process.env.SMTP_HOST || 'smtp.gmail.com';
const SMTP_PORT = Number(process.env.SMTP_PORT) || 465;
const SMTP_USER = process.env.SMTP_USER || '';
const SMTP_PASS = process.env.SMTP_PASS || '';
const MAIL_TO = (process.env.MAIL_TO || SMTP_USER)
  .split(',').map((s) => s.trim()).filter(Boolean);
const MAIL_FROM = process.env.MAIL_FROM || SMTP_USER;

const LIMIT_PER_IP = 3;                 // demandes par IP et par heure
const LIMIT_PER_IP_WINDOW = 60 * 60 * 1000;
const LIMIT_GLOBAL = 40;                // demandes par jour pour tout le site
const LIMIT_GLOBAL_WINDOW = 24 * 60 * 60 * 1000;
const MIN_FILL_TIME_MS = 2500;          // un humain met plus de 2,5 s à remplir le formulaire

// ---------------------------------------------------------------- services
let siteConfig = { siteName: 'Theo Server', tagline: '', services: [] };
const statuses = new Map(); // id -> { online, code, ms, checkedAt }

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
    siteConfig = {
      siteName: String(raw.siteName || 'Theo Server'),
      tagline: String(raw.tagline || ''),
      services,
    };
    return true;
  } catch (err) {
    console.error(`[services] ${SERVICES_FILE} illisible, ancienne version conservée : ${err.message}`);
    return false;
  }
}

function publicService(s) {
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
    url: String(s.url || ''),
    action,
    status: st
      ? { online: st.online, ms: st.ms, checkedAt: st.checkedAt }
      : { online: null, ms: null, checkedAt: null },
  };
}

async function checkOne(s) {
  if (!s.check) return; // pas de test configuré : état inconnu
  const started = Date.now();
  try {
    const res = await fetch(s.check, {
      method: 'GET',
      redirect: 'manual',
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      headers: { 'user-agent': 'theo-server-status/1.0' },
    });
    // Toute réponse HTTP < 500 (même 401 ou une redirection vers la connexion) = le service tourne.
    statuses.set(s.id, {
      online: res.status < 500,
      code: res.status,
      ms: Date.now() - started,
      checkedAt: new Date().toISOString(),
    });
    res.body?.cancel().catch(() => {});
  } catch {
    statuses.set(s.id, { online: false, code: 0, ms: null, checkedAt: new Date().toISOString() });
  }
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

// ---------------------------------------------------------------- anti-spam
const perIp = new Map(); // ip -> [timestamps]
let globalHits = [];

function allowed(ip) {
  const now = Date.now();
  globalHits = globalHits.filter((t) => now - t < LIMIT_GLOBAL_WINDOW);
  const hits = (perIp.get(ip) || []).filter((t) => now - t < LIMIT_PER_IP_WINDOW);
  perIp.set(ip, hits);
  return hits.length < LIMIT_PER_IP && globalHits.length < LIMIT_GLOBAL;
}
function record(ip) {
  const now = Date.now();
  perIp.get(ip).push(now);
  globalHits.push(now);
}
setInterval(() => {
  const now = Date.now();
  for (const [ip, hits] of perIp) {
    const keep = hits.filter((t) => now - t < LIMIT_PER_IP_WINDOW);
    if (keep.length) perIp.set(ip, keep); else perIp.delete(ip);
  }
}, 10 * 60 * 1000).unref();

const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

// ---------------------------------------------------------------- app
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 'loopback, linklocal, uniquelocal'); // Nginx Proxy Manager est sur le réseau Docker privé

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

app.get('/api/services', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    siteName: siteConfig.siteName,
    tagline: siteConfig.tagline,
    services: siteConfig.services.map(publicService),
  });
});

app.get('/api/services/:id', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const s = siteConfig.services.find((x) => x.id === req.params.id);
  if (!s) return res.status(404).json({ error: 'Service introuvable' });
  res.json({ siteName: siteConfig.siteName, service: publicService(s) });
});

app.post('/api/demande', async (req, res) => {
  const body = req.body || {};

  // Pièges à robots : champ caché rempli, ou formulaire envoyé trop vite -> on fait semblant que c'est passé.
  const tooFast = Date.now() - Number(body.openedAt || 0) < MIN_FILL_TIME_MS;
  if (clean(body.website, 100) || tooFast) return res.json({ ok: true });

  const title = clean(body.title, 120);
  const year = clean(body.year, 4);
  const who = clean(body.name, 60);
  const note = clean(body.note, 300);

  if (title.length < 2) return res.status(400).json({ error: 'Indique le titre du film.' });
  if (year && !(/^\d{4}$/.test(year) && +year >= 1888 && +year <= new Date().getFullYear() + 2)) {
    return res.status(400).json({ error: 'L\'année doit contenir 4 chiffres (ex. 1999).' });
  }
  if (!transporter || !MAIL_TO.length) {
    console.error('[mail] SMTP non configuré (SMTP_USER / SMTP_PASS / MAIL_TO)');
    return res.status(503).json({ error: 'L\'envoi de mails n\'est pas encore configuré sur le serveur.' });
  }

  const ip = req.ip || 'inconnue';
  if (!allowed(ip)) {
    return res.status(429).json({ error: 'Trop de demandes pour le moment. Réessaie plus tard.' });
  }

  const lines = [
    `Film demandé : ${title}${year ? ` (${year})` : ''}`,
    who ? `De la part de : ${who}` : 'De la part de : (anonyme)',
    note ? `Précision : ${note}` : null,
    '',
    `IP : ${ip}`,
    `Reçu le : ${new Date().toLocaleString('fr-BE', { timeZone: 'Europe/Brussels' })}`,
  ].filter((l) => l !== null);

  try {
    const info = await transporter.sendMail({
      from: `"${siteConfig.siteName.replace(/["\r\n]/g, '')}" <${MAIL_FROM || MAIL_TO[0]}>`,
      to: MAIL_TO,
      subject: `🎬 Demande de film : ${title}${year ? ` (${year})` : ''}`,
      text: lines.join('\n'),
    });
    record(ip);
    if (MAIL_DRY_RUN) console.log('[mail] (test, non envoyé)\n' + info.message);
    else console.log(`[mail] demande envoyée : ${title}`);
    res.json({ ok: true });
  } catch (err) {
    console.error('[mail] échec :', err.message);
    res.status(502).json({ error: 'Impossible d\'envoyer la demande pour le moment. Réessaie plus tard.' });
  }
});

// Pages
const pub = path.join(__dirname, 'public');
app.use(express.static(pub, { extensions: ['html'], index: 'index.html' }));
app.get('/service/:id', (req, res) => res.sendFile(path.join(pub, 'service.html')));
app.get('/demande', (req, res) => res.sendFile(path.join(pub, 'demande.html')));

app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Introuvable' });
  res.status(404).sendFile(path.join(pub, '404.html'));
});
app.use((err, req, res, next) => { // JSON invalide, corps trop gros...
  if (res.headersSent) return next(err);
  res.status(err.status || 400).json({ error: 'Requête invalide.' });
});

// ---------------------------------------------------------------- démarrage
loadServices();
checkAll();
setInterval(checkAll, CHECK_INTERVAL_MS);

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Theo Server à l'écoute sur le port ${PORT} — ${siteConfig.services.length} service(s)`);
  console.log(transporter
    ? (MAIL_DRY_RUN ? '[mail] mode test : aucun mail réel envoyé' : `[mail] SMTP ${SMTP_HOST}:${SMTP_PORT} -> ${MAIL_TO.join(', ')}`)
    : '[mail] SMTP non configuré : les demandes de films seront refusées');
});
