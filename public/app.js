'use strict';

const page = document.body.dataset.page;
const REFRESH_MS = 30000;

const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else node.setAttribute(k, v);
  }
  for (const c of children) if (c) node.append(c);
  return node;
};

const stateOf = (s) => (s.online === true ? 'on' : s.online === false ? 'off' : 'unknown');
const labelOf = (s) => (s.online === true ? 'En ligne' : s.online === false ? 'Hors ligne' : 'État inconnu');

function statusBadge(s) {
  return el('span', { class: 'status', 'data-state': stateOf(s), text: labelOf(s) });
}

function setBrand(name) {
  document.querySelectorAll('[data-sitename]').forEach((n) => { n.textContent = name; });
}

function ago(iso) {
  if (!iso) return '';
  const sec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (sec < 60) return `il y a ${sec} s`;
  return `il y a ${Math.round(sec / 60)} min`;
}

async function getJSON(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw Object.assign(new Error(res.statusText), { status: res.status });
  return res.json();
}

// ------------------------------------------------------------ accueil
async function renderHome() {
  const grid = document.getElementById('services');
  try {
    let data;
    try { data = await getJSON('/api/services/authorized'); }
    catch { data = await getJSON('/api/services'); }
    setBrand(data.siteName);
    document.title = data.siteName;
    document.getElementById('tagline').textContent = data.tagline;

    const known = data.services.filter((s) => s.status.online !== null);
    const up = known.filter((s) => s.status.online).length;
    const summary = document.getElementById('summary');
    const overall = known.length === 0 ? null : up === known.length ? true : up === 0 ? false : null;
    summary.replaceChildren(
      el('span', { class: 'status', 'data-state': stateOf({ online: overall }), 'aria-hidden': 'true' }),
      document.createTextNode(known.length ? `${up} service${up > 1 ? 's' : ''} sur ${known.length} en ligne` : 'Vérification en cours…'),
    );

    grid.replaceChildren(...data.services.map((s) => {
      const card = el('a', { class: 'card', href: `/service/${encodeURIComponent(s.id)}` },
        el('div', { class: 'icon', 'aria-hidden': 'true', text: s.icon }),
        el('h3', { text: s.name }),
        el('p', { text: s.short }),
        statusBadge(s.status));
      card.style.setProperty('--c', s.color);
      return card;
    }));
  } catch {
    grid.replaceChildren(el('p', { class: 'msg err', text: 'Impossible de charger les services pour le moment.' }));
  }
}

// ------------------------------------------------------------ page d'un service
async function renderService() {
  const root = document.getElementById('service');
  const id = decodeURIComponent(location.pathname.split('/').filter(Boolean).pop() || '');
  try {
    const { siteName, service: s } = await getJSON(`/api/services/${encodeURIComponent(id)}`);
    setBrand(siteName);
    document.title = `${s.name} · ${siteName}`;

    const actions = el('div', { class: 'actions' });
    if (s.url) actions.append(el('a', { class: 'btn', href: s.url, target: '_blank', rel: 'noopener noreferrer', text: `Ouvrir ${s.name} ↗` }));
    if (s.action) actions.append(el('a', { class: 'btn ghost', href: s.action.href, text: s.action.label }));

    const meta = s.status.checkedAt
      ? `${s.status.online && s.status.ms != null ? `Réponse en ${s.status.ms} ms · ` : ''}vérifié ${ago(s.status.checkedAt)}`
      : 'Cet état n\'est pas vérifié automatiquement.';

    const panel = el('div', { class: 'panel' },
      el('div', { class: 'head' },
        el('div', { class: 'icon', 'aria-hidden': 'true', text: s.icon }),
        el('div', {}, el('h1', { text: s.name }), statusBadge(s.status))),
      el('p', { class: 'desc', text: s.description }),
      actions,
      el('p', { class: 'meta', text: meta }));
    panel.style.setProperty('--c', s.color);
    root.replaceChildren(panel);
  } catch (err) {
    root.replaceChildren(err.status === 404
      ? el('p', { class: 'msg err', text: 'Ce service n\'existe pas.' })
      : el('p', { class: 'msg err', text: 'Impossible de charger ce service pour le moment.' }));
  }
}

// ------------------------------------------------------------ demande de film
function initRequest() {
  const form = document.getElementById('film-form');
  const msg = document.getElementById('film-msg');
  const btn = form.querySelector('button[type="submit"]');
  const openedAt = Date.now();

  const show = (kind, text) => {
    msg.className = `msg ${kind}`;
    msg.textContent = text;
    msg.hidden = false;
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    msg.hidden = true;
    const f = new FormData(form);
    const payload = {
      title: f.get('title'), year: f.get('year'), name: f.get('name'), email: f.get('email'),
      note: f.get('note'), website: f.get('website'), openedAt,
    };
    btn.disabled = true;
    btn.textContent = 'Envoi…';
    try {
      const res = await fetch('/api/demande', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Une erreur est survenue.');
      form.reset();
      show('ok', data.message || 'Ta demande a été enregistrée.');
    } catch (err) {
      show('err', err.message === 'Failed to fetch' ? 'Connexion impossible. Réessaie dans un instant.' : err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = 'Envoyer la demande';
    }
  });
}

function initLogin() {
  const form = document.getElementById('login-form');
  const msg = document.getElementById('login-msg');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    msg.hidden = true;
    const values = new FormData(form);
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: values.get('email'), password: values.get('password') }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Connexion impossible.');
      sessionStorage.setItem('theoCsrf', data.csrfToken);
      location.assign(data.user.role === 'admin' ? '/admin.html' : '/');
    } catch (error) {
      msg.textContent = error.message;
      msg.hidden = false;
    }
  });
}

async function configureAuthNav() {
  const nav = document.querySelector('nav[aria-label="Navigation principale"]');
  if (!nav) return;
  try {
    const data = await getJSON('/api/auth/me');
    sessionStorage.setItem('theoCsrf', data.csrfToken);
    nav.querySelector('a[href="/connexion"]')?.remove();
    if (nav.querySelector('[data-logout]')) return;
    const button = el('button', { class: 'nav-button', 'data-logout': '', type: 'button', text: 'Déconnexion' });
    button.addEventListener('click', async () => {
      await fetch('/api/auth/logout', {
        method: 'POST',
        headers: { 'X-CSRF-Token': sessionStorage.getItem('theoCsrf') || '' },
      });
      sessionStorage.removeItem('theoCsrf');
      location.assign('/');
    });
    nav.append(button);
  } catch {
    sessionStorage.removeItem('theoCsrf');
  }
}

// ------------------------------------------------------------ démarrage
if (page === 'home') { renderHome(); setInterval(renderHome, REFRESH_MS); }
if (page === 'service') { renderService(); setInterval(renderService, REFRESH_MS); }
if (page === 'request') {
  initRequest();
  getJSON('/api/services').then((d) => { setBrand(d.siteName); }).catch(() => {});
}
if (page === 'login') initLogin();
configureAuthNav();
