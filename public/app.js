'use strict';

/* ==========================================================================
   Theo Server — interface publique (accueil, service, demande, connexion, 404)
   Les routes API, l'authentification (cookie + jeton CSRF) et les charges
   utiles envoyées au serveur sont inchangées : seule la présentation évolue.
   ========================================================================== */
(() => {
const page = document.body.dataset.page;
const REFRESH_MS = 30000;

// ------------------------------------------------------------ icônes (SVG en ligne)
const ICONS = {
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  alert: '<circle cx="12" cy="12" r="9"/><path d="M12 7.5V13"/><path d="M12 16.5v.01"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 7.5v.01"/>',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M3 3l18 18"/><path d="M10.6 5.1A10.6 10.6 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.7A17 17 0 0 0 2 12s3.6 7 10 7a10 10 0 0 0 4.3-1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  refresh: '<path d="M21 12a9 9 0 0 1-15.5 6.2L3 16"/><path d="M3 21v-5h5"/><path d="M3 12A9 9 0 0 1 18.5 5.8L21 8"/><path d="M21 3v5h-5"/>',
  arrowUpRight: '<path d="M7 17 17 7"/><path d="M8 7h9v9"/>',
  arrowRight: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  arrowLeft: '<path d="M19 12H5"/><path d="m12 19-7-7 7-7"/>',
  logout: '<path d="M9 21H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3h3"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>',
  shield: '<path d="M12 3 4 6v6c0 4.5 3.2 8 8 9 4.8-1 8-4.5 8-9V6l-8-3z"/><path d="m9 12 2 2 4-4"/>',
  inbox: '<path d="M3 13h5l1.5 3h5L16 13h5"/><path d="M5.5 5h13L21 13v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-5l2.5-8z"/>',
  wifiOff: '<path d="M3 3l18 18"/><path d="M8.5 16.4a5 5 0 0 1 7 0"/><path d="M5 12.9a10 10 0 0 1 3.2-2.1M10.7 8.1A10 10 0 0 1 19 12.9"/><path d="M2 8.8a15 15 0 0 1 4.2-2.7M9.5 5.3A15 15 0 0 1 22 8.8"/><path d="M12 20v.01"/>',
  compass: '<circle cx="12" cy="12" r="9"/><path d="m15.5 8.5-2 5-5 2 2-5 5-2z"/>',
  server: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5v.01M7 16.5v.01"/>',
  send: '<path d="m22 2-7 20-4-9-9-4 20-7z"/><path d="M22 2 11 13"/>',
};

function icon(name, cls = '') {
  const t = document.createElement('template');
  t.innerHTML = `<svg class="ico ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICONS[name] || ''}</svg>`;
  return t.content.firstChild;
}

// ------------------------------------------------------------ utilitaires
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

const byId = (id) => document.getElementById(id);
const setText = (node, text) => { if (node && node.textContent !== text) node.textContent = text; };

const stateOf = (s) => (s.online === true ? 'on' : s.online === false ? 'off' : 'unknown');
const labelOf = (s) => (s.online === true ? 'En ligne' : s.online === false ? 'Hors ligne' : 'État inconnu');

function statusBadge(s) {
  return el('span', { class: 'status', 'data-state': stateOf(s), text: labelOf(s) });
}

function setBrand(name) {
  if (!name) return;
  document.querySelectorAll('[data-sitename]').forEach((n) => { n.textContent = name; });
}

function ago(iso) {
  if (!iso) return '';
  const sec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (sec < 60) return `il y a ${sec} s`;
  const min = Math.round(sec / 60);
  if (min < 60) return `il y a ${min} min`;
  const h = Math.round(min / 60);
  if (h < 48) return `il y a ${h} h`;
  return `il y a ${Math.round(h / 24)} j`;
}

async function getJSON(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw Object.assign(new Error(res.statusText), { status: res.status });
  return res.json();
}

// « il y a X s » se met à jour tout seul entre deux rafraîchissements
setInterval(() => {
  document.querySelectorAll('[data-ago]').forEach((n) => setText(n, ago(n.dataset.ago)));
}, 10000);

// ------------------------------------------------------------ retours visuels (messages, notifications, boutons)
function toast(kind, text, ms = 4600, onClick = null) {
  let box = byId('toasts');
  if (!box) {
    box = el('div', { class: 'toasts', id: 'toasts', 'aria-live': 'polite', 'aria-label': 'Notifications' });
    document.body.append(box);
  }
  while (box.children.length >= 3) box.firstElementChild.remove();
  const node = el('div', { class: `toast ${kind}` },
    icon(kind === 'ok' ? 'check' : kind === 'err' ? 'alert' : 'info'),
    el('span', { text }));
  if (onClick) {
    node.style.cursor = 'pointer';
    node.title = 'Cliquer pour ouvrir la demande';
  }
  box.append(node);
  const close = () => {
    if (node.dataset.leaving) return;
    node.dataset.leaving = '1';
    node.addEventListener('animationend', () => node.remove(), { once: true });
    setTimeout(() => node.remove(), 400);
  };
  if (onClick) {
    node.addEventListener('click', (event) => { event.stopPropagation(); try { onClick(); } finally { close(); } });
  } else {
    node.addEventListener('click', close);
  }
  setTimeout(close, ms);
}

function setMsg(box, kind, text, shake = false) {
  box.className = `msg ${kind}`;
  box.setAttribute('role', kind === 'err' ? 'alert' : 'status');
  box.replaceChildren(icon(kind === 'ok' ? 'check' : kind === 'err' ? 'alert' : 'info'), el('span', { text }));
  box.hidden = false;
  box.classList.remove('pop', 'shake');
  void box.offsetWidth; // relance l'animation
  box.classList.add(shake ? 'shake' : 'pop');
}

// état d'un bouton : idle | loading | success
function setButton(btn, state, label) {
  btn.classList.toggle('is-loading', state === 'loading');
  btn.classList.toggle('is-success', state === 'success');
  const lead = state === 'loading' ? el('span', { class: 'spinner', 'aria-hidden': 'true' }) : state === 'success' ? icon('check') : null;
  const trail = state === 'idle' && btn.dataset.icon ? icon(btn.dataset.icon) : null;
  btn.replaceChildren(...[lead, el('span', { text: label }), trail].filter(Boolean));
}

function errorState(title, text, retry) {
  const node = el('div', { class: 'state err', role: 'alert' },
    el('div', { class: 'state-icon' }, icon('wifiOff')),
    el('h3', { text: title }),
    el('p', { text }));
  if (retry) {
    const b = el('button', { class: 'btn ghost sm', type: 'button' }, icon('refresh'), el('span', { text: 'Réessayer' }));
    b.addEventListener('click', retry);
    node.append(b);
  }
  return node;
}

// ------------------------------------------------------------ accueil
const home = { cards: new Map(), states: new Map(), busy: false, last: 0, failing: false, loaded: false };

function setStat(id, value, suffix) {
  const node = byId(id);
  if (!node) return;
  node.replaceChildren(document.createTextNode(String(value)), ...(suffix ? [el('small', { text: suffix })] : []));
}

function updateCard(card, s) {
  if (s.color) card.style.setProperty('--c', s.color); else card.style.removeProperty('--c');
  setText(card.querySelector('.icon'), s.icon || '');
  setText(card.querySelector('h3'), s.name);
  setText(card.querySelector('p'), s.short || '');
  const badge = card.querySelector('.status');
  const state = stateOf(s.status);
  if (badge.dataset.state !== state) badge.dataset.state = state;
  setText(badge, labelOf(s.status));
  setText(card.querySelector('.latency'), s.status.online && s.status.ms != null ? `${s.status.ms} ms` : '');
}

function buildCard(s, index) {
  const card = el('a', { class: 'card', href: `/service/${encodeURIComponent(s.id)}` },
    el('div', { class: 'card-top' },
      el('div', { class: 'icon', 'aria-hidden': 'true' }),
      el('span', { class: 'card-go', 'aria-hidden': 'true' }, icon('arrowUpRight'))),
    el('div', { class: 'card-body' }, el('h3'), el('p')),
    el('div', { class: 'card-foot' }, statusBadge(s.status), el('span', { class: 'latency' })));
  card.style.setProperty('--i', String(Math.min(index, 12)));
  updateCard(card, s);
  return card;
}

function flashCard(card, online) {
  card.style.setProperty('--flash', online ? 'var(--ok)' : 'var(--bad)');
  card.removeAttribute('data-flash');
  void card.offsetWidth;
  card.setAttribute('data-flash', '');
  setTimeout(() => card.removeAttribute('data-flash'), 1500);
}

async function renderHome() {
  if (home.busy) return;
  home.busy = true;
  const grid = byId('services');
  const refresh = byId('refresh');
  if (refresh) { refresh.classList.add('is-spinning'); refresh.disabled = true; }
  const minSpin = new Promise((r) => setTimeout(r, 600));
  try {
    let data;
    try { data = await getJSON('/api/services/authorized'); }
    catch { data = await getJSON('/api/services'); }
    setBrand(data.siteName);
    if (data.siteName) document.title = data.siteName;
    if (data.tagline != null) byId('tagline').textContent = data.tagline;

    // indicateurs
    const known = data.services.filter((s) => s.status.online !== null);
    const up = known.filter((s) => s.status.online).length;
    const down = known.filter((s) => s.status.online === false).length;
    const ms = known.filter((s) => s.status.online && typeof s.status.ms === 'number').map((s) => s.status.ms);
    const summary = byId('summary');
    const overall = known.length === 0 ? null : up === known.length ? true : up === 0 ? false : null;
    summary.replaceChildren(
      el('span', { class: 'status', 'data-state': stateOf({ online: overall }), 'aria-hidden': 'true' }),
      document.createTextNode(known.length ? `${up} service${up > 1 ? 's' : ''} sur ${known.length} en ligne` : 'Vérification en cours…'),
    );
    setStat('stat-online', known.length ? up : '–', known.length ? `/ ${known.length}` : '');
    setStat('stat-offline', known.length ? down : '–');
    const latencyTile = byId('stat-latency-tile');
    if (latencyTile) {
      latencyTile.hidden = ms.length === 0;
      if (ms.length) setStat('stat-latency', Math.round(ms.reduce((a, b) => a + b, 0) / ms.length), 'ms');
    }

    // cartes : mise à jour sur place (pas de réanimation, le focus clavier est conservé)
    const ordered = [];
    data.services.forEach((s, index) => {
      let card = home.cards.get(s.id);
      const online = s.status.online;
      if (!card) {
        card = buildCard(s, index);
        home.cards.set(s.id, card);
      } else {
        const before = home.states.get(s.id);
        updateCard(card, s);
        if (home.loaded && before !== undefined && before !== null && online !== null && before !== online) {
          flashCard(card, online);
          toast(online ? 'ok' : 'err', `${s.name} est ${online ? 'de nouveau en ligne' : 'hors ligne'}.`);
        }
      }
      home.states.set(s.id, online);
      ordered.push(card);
    });
    const ids = new Set(data.services.map((s) => s.id));
    for (const id of [...home.cards.keys()]) if (!ids.has(id)) { home.cards.delete(id); home.states.delete(id); }
    const current = [...grid.children];
    if (current.length !== ordered.length || current.some((n, i) => n !== ordered[i])) grid.replaceChildren(...ordered);
    grid.setAttribute('aria-busy', 'false');

    home.loaded = true;
    home.last = Date.now();
    home.failing = false;
    const updated = byId('updated');
    if (updated) { updated.removeAttribute('data-failing'); updated.dataset.ago = new Date(home.last).toISOString(); setText(updated, 'actualisé à l’instant'); }
  } catch {
    const updated = byId('updated');
    if (!home.loaded) {
      grid.replaceChildren(errorState('Services injoignables', 'Impossible de charger les services pour le moment.', () => renderHome()));
      grid.setAttribute('aria-busy', 'false');
      byId('summary').replaceChildren(
        el('span', { class: 'status', 'data-state': 'unknown', 'aria-hidden': 'true' }),
        document.createTextNode('Vérification impossible'));
    } else {
      if (updated) { delete updated.dataset.ago; updated.setAttribute('data-failing', ''); setText(updated, 'actualisation impossible'); }
      if (!home.failing) toast('err', 'Actualisation impossible. Nouvel essai automatique dans un instant.');
    }
    home.failing = true;
  } finally {
    await minSpin;
    home.busy = false;
    if (refresh) { refresh.classList.remove('is-spinning'); refresh.disabled = false; }
  }
}

function initHome() {
  const refresh = byId('refresh');
  if (refresh) refresh.addEventListener('click', () => renderHome());
  // halo qui suit le curseur
  const grid = byId('services');
  if (grid && matchMedia('(hover: hover)').matches) {
    grid.addEventListener('pointermove', (e) => {
      const card = e.target.closest ? e.target.closest('.card') : null;
      if (!card || card.classList.contains('skeleton')) return;
      const r = card.getBoundingClientRect();
      card.style.setProperty('--mx', `${e.clientX - r.left}px`);
      card.style.setProperty('--my', `${e.clientY - r.top}px`);
    });
  }
  renderHome();
  setInterval(() => { if (!document.hidden) renderHome(); }, REFRESH_MS);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && Date.now() - home.last > REFRESH_MS / 2) renderHome();
  });
}

// ------------------------------------------------------------ page d'un service
const svc = { built: false, refs: null, sig: '', failing: false };

function fact(label, valueNode) {
  return el('div', { class: 'fact' }, el('span', { class: 'fact-label', text: label }), valueNode);
}

function buildPanel() {
  const refs = {
    icon: el('div', { class: 'icon', 'aria-hidden': 'true' }),
    name: el('h1'),
    badge: el('span', { class: 'status', 'data-state': 'unknown' }),
    desc: el('p', { class: 'desc' }),
    facts: el('div', { class: 'facts' }),
    actions: el('div', { class: 'actions' }),
    meta: el('p', { class: 'meta' }),
    latency: el('span', { class: 'fact-value mono' }),
    checked: el('span', { class: 'fact-value mono' }),
  };
  refs.panel = el('div', { class: 'panel' },
    el('div', { class: 'head' }, refs.icon, el('div', {}, refs.name, refs.badge)),
    refs.desc, refs.facts, refs.actions, refs.meta);
  return refs;
}

function updatePanel(refs, s) {
  const p = refs.panel;
  if (s.color) p.style.setProperty('--c', s.color); else p.style.removeProperty('--c');
  setText(refs.icon, s.icon || '');
  setText(refs.name, s.name);
  setText(refs.desc, s.description || '');
  const state = stateOf(s.status);
  if (refs.badge.dataset.state !== state) refs.badge.dataset.state = state;
  setText(refs.badge, labelOf(s.status));

  const checked = !!s.status.checkedAt;
  refs.facts.hidden = !checked;
  if (checked) {
    if (!refs.facts.children.length) {
      refs.facts.append(
        fact('Temps de réponse', refs.latency),
        fact('Dernière vérification', refs.checked));
    }
    setText(refs.latency, s.status.online && s.status.ms != null ? `${s.status.ms} ms` : '—');
    refs.checked.dataset.ago = s.status.checkedAt;
    setText(refs.checked, ago(s.status.checkedAt));
    setText(refs.meta, '');
  } else {
    setText(refs.meta, 'Cet état n\'est pas vérifié automatiquement.');
  }

  // boutons d'action : reconstruits seulement s'ils changent
  const sig = JSON.stringify([s.name, s.url || '', s.action ? [s.action.href, s.action.label] : '']);
  if (sig !== svc.sig) {
    svc.sig = sig;
    refs.actions.replaceChildren();
    if (s.url) refs.actions.append(el('a', { class: 'btn', href: s.url, target: '_blank', rel: 'noopener noreferrer' }, el('span', { text: `Ouvrir ${s.name}` }), icon('arrowUpRight')));
    if (s.action) refs.actions.append(el('a', { class: 'btn ghost', href: s.action.href, text: s.action.label }));
    refs.actions.hidden = !refs.actions.children.length;
  }
}

async function renderService() {
  const root = byId('service');
  const id = decodeURIComponent(location.pathname.split('/').filter(Boolean).pop() || '');
  try {
    const { siteName, service: s } = await getJSON(`/api/services/${encodeURIComponent(id)}`);
    setBrand(siteName);
    document.title = `${s.name} · ${siteName}`;
    if (!svc.built) {
      svc.refs = buildPanel();
      svc.built = true;
      root.replaceChildren(svc.refs.panel);
      root.setAttribute('aria-busy', 'false');
    }
    updatePanel(svc.refs, s);
    svc.failing = false;
  } catch (err) {
    if (svc.built) {
      if (!svc.failing) toast('err', 'Actualisation impossible. Nouvel essai automatique dans un instant.');
      svc.failing = true;
      return;
    }
    root.setAttribute('aria-busy', 'false');
    if (err.status === 404) {
      const node = el('div', { class: 'state', role: 'alert' },
        el('div', { class: 'state-icon' }, icon('compass')),
        el('h3', { text: 'Ce service n\'existe pas.' }),
        el('p', { text: 'Il a peut-être été retiré, ou l\'adresse est incorrecte.' }),
        el('a', { class: 'btn ghost sm', href: '/' }, icon('arrowLeft'), el('span', { text: 'Tous les services' })));
      root.replaceChildren(node);
    } else {
      root.replaceChildren(errorState('Chargement impossible', 'Impossible de charger ce service pour le moment.', () => renderService()));
    }
  }
}

// ------------------------------------------------------------ champs de formulaire (erreurs en ligne)
function fieldError(input, text) {
  const holder = input.closest('label') || input.parentElement;
  let err = holder.querySelector('.field-error');
  if (!text) {
    if (err) err.remove();
    input.removeAttribute('aria-invalid');
    input.removeAttribute('aria-describedby');
    return;
  }
  if (!err) {
    err = el('span', { class: 'field-error', role: 'alert', id: `${input.name}-error` });
    holder.append(err);
  }
  err.replaceChildren(icon('alert'), el('span', { text }));
  input.setAttribute('aria-invalid', 'true');
  input.setAttribute('aria-describedby', err.id);
}

// ------------------------------------------------------------ demande de film
function initRequest() {
  const form = byId('film-form');
  const msg = byId('film-msg');
  const btn = form.querySelector('button[type="submit"]');
  const note = form.querySelector('[name="note"]');
  const counter = byId('note-count');
  const openedAt = Date.now();
  let resetTimer = 0;

  const updateCounter = () => {
    if (!counter || !note) return;
    counter.textContent = `${note.value.length}/${note.maxLength}`;
    if (note.value.length >= note.maxLength * 0.9) counter.setAttribute('data-near', ''); else counter.removeAttribute('data-near');
  };
  if (note) note.addEventListener('input', updateCounter);
  form.addEventListener('input', (e) => { if (e.target.getAttribute && e.target.getAttribute('aria-invalid')) fieldError(e.target, ''); });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    msg.hidden = true;
    clearTimeout(resetTimer);
    const f = new FormData(form);

    // contrôles légers côté client (le serveur reste l'autorité)
    const titleInput = form.querySelector('[name="title"]');
    const emailInput = form.querySelector('[name="email"]');
    let invalid = null;
    if (!String(f.get('title') || '').trim()) { fieldError(titleInput, 'Indique le titre du film.'); invalid = invalid || titleInput; }
    if (String(f.get('email') || '').trim() && !emailInput.checkValidity()) { fieldError(emailInput, 'Cette adresse e-mail n\'a pas l\'air valide.'); invalid = invalid || emailInput; }
    if (invalid) { invalid.focus(); return; }

    const payload = {
      title: f.get('title'), year: f.get('year'), name: f.get('name'), email: f.get('email'),
      note: f.get('note'), website: f.get('website'), openedAt,
    };
    btn.disabled = true;
    setButton(btn, 'loading', 'Envoi…');
    let ok = false;
    try {
      const res = await fetch('/api/demande', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Une erreur est survenue.');
      form.reset();
      updateCounter();
      ok = true;
      setMsg(msg, 'ok', data.message || 'Ta demande a été enregistrée.');
      msg.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    } catch (err) {
      setMsg(msg, 'err', err.message === 'Failed to fetch' ? 'Connexion impossible. Réessaie dans un instant.' : err.message, true);
      msg.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    } finally {
      btn.disabled = false;
      if (ok) {
        setButton(btn, 'success', 'Demande envoyée');
        resetTimer = setTimeout(() => setButton(btn, 'idle', 'Envoyer la demande'), 2400);
      } else {
        setButton(btn, 'idle', 'Envoyer la demande');
      }
    }
  });
}

// ------------------------------------------------------------ connexion
function initLogin() {
  const form = byId('login-form');
  const msg = byId('login-msg');
  const btn = form.querySelector('button[type="submit"]');
  const pwd = form.querySelector('[name="password"]');
  const reveal = byId('reveal');
  let busy = false;

  if (reveal) {
    reveal.addEventListener('click', () => {
      const show = pwd.type === 'password';
      pwd.type = show ? 'text' : 'password';
      reveal.setAttribute('aria-pressed', String(show));
      reveal.setAttribute('aria-label', show ? 'Masquer le mot de passe' : 'Afficher le mot de passe');
      reveal.replaceChildren(icon(show ? 'eyeOff' : 'eye'));
      pwd.focus();
    });
  }
  form.addEventListener('input', () => {
    form.querySelectorAll('[aria-invalid]').forEach((i) => i.removeAttribute('aria-invalid'));
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    msg.hidden = true;
    const values = new FormData(form);
    btn.disabled = true;
    setButton(btn, 'loading', 'Connexion…');
    let redirecting = false;
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: values.get('email'), password: values.get('password') }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || 'Connexion impossible.');
      sessionStorage.setItem('theoCsrf', data.csrfToken);
      redirecting = true;
      setButton(btn, 'success', 'Connecté');
      const target = data.user.role === 'admin' ? '/admin.html' : '/';
      setTimeout(() => location.assign(target), 380);
    } catch (error) {
      setMsg(msg, 'err', error.message === 'Failed to fetch' ? 'Connexion impossible. Réessaie dans un instant.' : error.message, true);
      form.querySelectorAll('input').forEach((i) => i.setAttribute('aria-invalid', 'true'));
    } finally {
      if (!redirecting) { btn.disabled = false; setButton(btn, 'idle', 'Se connecter'); busy = false; }
    }
  });
}

// ------------------------------------------------------------ navigation selon la session
async function configureAuthNav() {
  if (page === 'admin') return; // la page admin a sa propre navigation (déconnexion incluse)
  const nav = document.querySelector('nav[aria-label="Navigation principale"]');
  if (!nav) return;
  try {
    const data = await getJSON('/api/auth/me');
    sessionStorage.setItem('theoCsrf', data.csrfToken);
    nav.querySelector('a[href="/connexion"]')?.remove();
    if (data.user && data.user.role === 'admin' && !nav.querySelector('a[href="/admin.html"]')) {
      nav.append(el('a', { href: '/admin.html' }, icon('shield'), el('span', { text: 'Admin' })));
    }
    if (nav.querySelector('[data-logout]')) return;
    const button = el('button', { class: 'nav-button', 'data-logout': '', type: 'button' }, icon('logout'), el('span', { text: 'Déconnexion' }));
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        await fetch('/api/auth/logout', {
          method: 'POST',
          headers: { 'X-CSRF-Token': sessionStorage.getItem('theoCsrf') || '' },
        });
        sessionStorage.removeItem('theoCsrf');
        location.assign('/');
      } catch {
        button.disabled = false;
        toast('err', 'Déconnexion impossible. Réessaie dans un instant.');
      }
    });
    nav.append(button);
  } catch {
    sessionStorage.removeItem('theoCsrf');
  }
}

// ------------------------------------------------------------ transition de page
// Les navigateurs récents font un fondu natif (View Transitions, voir style.css).
// Pour les autres, on garde un voile qui s'estompe.
(function () {
  if ('CSSViewTransitionRule' in window) return;
  const overlay = document.createElement('div');
  overlay.className = 'page-transition';
  document.body.prepend(overlay);

  const isInternal = (a) => {
    if (!a || !a.getAttribute) return false;
    const href = a.getAttribute('href');
    if (!href || href.startsWith('#') || href.startsWith('mailto:') || href.startsWith('tel:')) return false;
    if (a.target && a.target !== '_self') return false;
    try {
      const url = new URL(a.href, location.href);
      return url.origin === location.origin && url.pathname !== location.pathname;
    } catch (e) { return false; }
  };

  document.addEventListener('click', (e) => {
    const a = e.target && e.target.closest ? e.target.closest('a') : null;
    if (!isInternal(a)) return;
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    overlay.classList.add('is-active');
    window.setTimeout(() => { location.href = a.href; }, 170);
  });

  const clear = () => overlay.classList.remove('is-active');
  window.addEventListener('pageshow', clear);
  window.addEventListener('load', clear);
  requestAnimationFrame(clear);
})();

// ------------------------------------------------------------ thème clair / sombre
function applyTheme(theme, animate) {
  const root = document.documentElement;
  if (animate) {
    root.classList.add('theme-anim');
    clearTimeout(applyTheme.timer);
    applyTheme.timer = setTimeout(() => root.classList.remove('theme-anim'), 380);
  }
  root.setAttribute('data-theme', theme);
  const light = theme === 'light';
  const btn = byId('theme-toggle');
  if (btn) {
    const label = light ? 'Passer au thème sombre' : 'Passer au thème clair';
    btn.setAttribute('aria-label', label);
    btn.title = label;
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', light ? '#f3f5f9' : '#080b10');
}
function initTheme() {
  applyTheme(document.documentElement.getAttribute('data-theme') || 'dark', false);
  const btn = byId('theme-toggle');
  if (btn) {
    btn.addEventListener('click', () => {
      const next = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
      applyTheme(next, true);
      try { localStorage.setItem('theo-theme', next); } catch (e) {}
    });
  }
}

// ------------------------------------------------------------ démarrage
initTheme();
if (page === 'home') initHome();
if (page === 'service') {
  renderService();
  setInterval(() => { if (!document.hidden) renderService(); }, REFRESH_MS);
}
if (page === 'request') {
  initRequest();
  getJSON('/api/services').then((d) => { setBrand(d.siteName); }).catch(() => {});
}
if (page === 'login') initLogin();
configureAuthNav();

// utilisé par admin.js (même origine, chargé après ce fichier)
window.TheoUI = { icon, toast, setMsg, setButton, el, ago };
})();
