'use strict';

/* ==========================================================================
   Theo Server — administration des demandes de films
   Mêmes routes API, même jeton CSRF, mêmes valeurs de statut qu'avant :
   seuls l'affichage et les retours visuels (chargement, succès, erreur) changent.
   Dépend de app.js (chargé avant) pour le thème, les notifications et les icônes.
   ========================================================================== */

const body = document.body;
const csrfKey = 'theoCsrf';
const pageSize = 50;
let offset = 0;
let total = 0;
let loadSeq = 0;

const UI = window.TheoUI || {};
const byId = (id) => document.getElementById(id);
const notify = (kind, text) => { if (UI.toast) UI.toast(kind, text); };
const ico = (name) => (UI.icon ? UI.icon(name) : null);

// Libellés affichés (les valeurs envoyées au serveur restent celles d'origine)
const REQUEST_LABELS = { pending: 'En attente', approved: 'Approuvée', rejected: 'Refusée', added: 'Ajoutée' };
const MAIL_LABELS = { pending: 'En attente', sending: 'Envoi…', sent: 'Envoyé', failed: 'Échec', cancelled: 'Annulé' };
const MAIL_TONES = { pending: 'warn', sending: 'info', sent: 'ok', failed: 'bad', cancelled: '' };

const cell = (text, label, col) => {
  const node = document.createElement('td');
  node.textContent = text || '—';
  if (!text) node.classList.add('cell-muted');
  if (label) node.dataset.label = label;
  if (col) node.dataset.col = col;
  return node;
};

async function api(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body) headers['Content-Type'] = 'application/json';
  if (options.method && options.method !== 'GET') headers['X-CSRF-Token'] = sessionStorage.getItem(csrfKey) || '';
  const response = await fetch(url, { ...options, headers, cache: 'no-store' });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || 'Requête impossible.');
  return data;
}

function showError(message) {
  const box = byId('admin-msg');
  if (UI.setMsg) UI.setMsg(box, 'err', message, true);
  else { box.textContent = message; box.hidden = false; }
}

function filtersActive() {
  return Boolean(byId('request-status').value || byId('mail-status').value);
}

// ------------------------------------------------------------ états vides / erreurs
function stateRow(kind, title, text, action) {
  const row = document.createElement('tr');
  row.className = 'empty-row';
  const td = document.createElement('td');
  td.className = 'empty-cell';
  td.colSpan = 7;
  const box = document.createElement('div');
  box.className = `state${kind === 'err' ? ' err' : ''}`;
  const iconBox = document.createElement('div');
  iconBox.className = 'state-icon';
  const symbol = ico(kind === 'err' ? 'wifiOff' : 'inbox');
  if (symbol) iconBox.append(symbol);
  const h = document.createElement('h3');
  h.textContent = title;
  const p = document.createElement('p');
  p.textContent = text;
  box.append(iconBox, h, p);
  if (action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn ghost sm';
    button.textContent = action.label;
    button.addEventListener('click', action.run);
    box.append(button);
  }
  td.append(box);
  row.append(td);
  return row;
}

// ------------------------------------------------------------ une ligne de demande
function buildRow(request, index) {
  const row = document.createElement('tr');
  row.id = `request-row-${request.id}`;
  row.className = 'row-in';
  row.style.setProperty('--i', String(Math.min(index, 20)));

  // Date
  const created = new Date(request.created_at);
  const dateCell = document.createElement('td');
  dateCell.dataset.label = 'Date';
  dateCell.dataset.col = 'date';
  if (Number.isNaN(created.getTime())) {
    dateCell.textContent = '—';
  } else {
    const wrap = document.createElement('div');
    wrap.className = 'cell-date';
    wrap.title = created.toLocaleString('fr-FR');
    const day = document.createElement('b');
    day.textContent = created.toLocaleDateString('fr-FR', { day: '2-digit', month: 'short', year: 'numeric' });
    const time = document.createElement('span');
    time.textContent = created.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    wrap.append(day, time);
    dateCell.append(wrap);
  }
  row.append(dateCell);

  // Titre
  const titleCell = document.createElement('td');
  titleCell.dataset.label = 'Titre';
  titleCell.dataset.col = 'title';
  const title = document.createElement('span');
  title.className = 'cell-title';
  title.textContent = request.title;
  if (request.year) {
    const year = document.createElement('small');
    year.textContent = `(${request.year})`;
    title.append(year);
  }
  titleCell.append(title);
  row.append(titleCell);

  // Demandeur / e-mail
  row.append(cell(request.requester_name, 'Demandeur', 'name'));
  const emailCell = cell(request.requester_email, 'E-mail', 'email');
  if (request.requester_email) {
    const link = document.createElement('a');
    link.href = `mailto:${request.requester_email}`;
    link.textContent = request.requester_email;
    emailCell.replaceChildren(link);
  }
  row.append(emailCell);

  // Statut de la demande (liste déroulante qui enregistre au changement)
  const requestStatus = document.createElement('td');
  requestStatus.dataset.label = 'Demande';
  requestStatus.dataset.col = 'status';
  const statusSelect = document.createElement('select');
  statusSelect.setAttribute('aria-label', `Statut de la demande « ${request.title} »`);
  for (const status of ['pending', 'approved', 'rejected', 'added']) {
    const option = document.createElement('option');
    option.value = status;
    option.textContent = REQUEST_LABELS[status];
    option.selected = status === request.request_status;
    statusSelect.append(option);
  }
  let current = request.request_status;
  statusSelect.dataset.status = current;
  statusSelect.addEventListener('change', async () => {
    const next = statusSelect.value;
    statusSelect.disabled = true;
    try {
      await api(`/api/admin/movie-requests/${request.id}/status`, {
        method: 'POST', body: JSON.stringify({ status: next }),
      });
      current = next;
      statusSelect.dataset.status = next;
      notify('ok', `« ${request.title} » : ${REQUEST_LABELS[next].toLowerCase()}.`);
      loadStats();
    } catch (error) {
      statusSelect.value = current;
      showError(error.message);
      notify('err', error.message);
    } finally {
      statusSelect.disabled = false;
    }
  });
  requestStatus.append(statusSelect);
  row.append(requestStatus);

  // Statut de la notification e-mail
  const mailCell = document.createElement('td');
  mailCell.dataset.label = 'Notification';
  mailCell.dataset.col = 'mail';
  const chip = document.createElement('span');
  chip.className = 'chip';
  chip.dataset.tone = MAIL_TONES[request.mail_status] || '';
  if (request.mail_status === 'sending') chip.dataset.pulse = '';
  chip.textContent = MAIL_LABELS[request.mail_status] || request.mail_status;
  chip.title = request.mail_status;
  mailCell.append(chip);
  if (request.mail_error) {
    const error = document.createElement('span');
    error.className = 'mail-error';
    error.textContent = request.mail_error;
    mailCell.append(error);
  }
  row.append(mailCell);

  // Action
  const action = document.createElement('td');
  action.dataset.label = 'Action';
  action.dataset.col = 'action';
  if (request.mail_status === 'failed') {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn ghost sm';
    button.textContent = 'Retenter l’envoi';
    button.addEventListener('click', async () => {
      button.disabled = true;
      if (UI.setButton) UI.setButton(button, 'loading', 'Envoi…');
      try {
        await api(`/api/admin/movie-requests/${request.id}/retry-mail`, { method: 'POST' });
        notify('ok', `Nouvel essai d’envoi lancé pour « ${request.title} ».`);
        await loadRequests();
        await loadStats();
      } catch (error) {
        showError(error.message);
        notify('err', error.message);
        button.disabled = false;
        if (UI.setButton) UI.setButton(button, 'idle', 'Retenter l’envoi');
      }
    });
    action.append(button);
  } else {
    action.textContent = '—';
    action.classList.add('cell-muted', 'cell-none');
  }
  row.append(action);
  return row;
}

// ------------------------------------------------------------ chargement de la liste
async function loadRequests() {
  const seq = ++loadSeq;
  const wrap = byId('table-wrap');
  const table = byId('requests');
  const refresh = byId('refresh');
  byId('admin-msg').hidden = true;
  wrap.classList.add('is-loading');
  table.setAttribute('aria-busy', 'true');
  if (refresh) { refresh.classList.add('is-spinning'); refresh.disabled = true; }

  const params = new URLSearchParams({ limit: String(pageSize), offset: String(offset) });
  const requestStatus = byId('request-status').value;
  const mailStatus = byId('mail-status').value;
  if (requestStatus) params.set('requestStatus', requestStatus);
  if (mailStatus) params.set('mailStatus', mailStatus);

  try {
    const data = await api(`/api/admin/movie-requests?${params}`);
    if (seq !== loadSeq) return; // une requête plus récente est en cours
    total = data.total;
    const rows = data.requests.map((request, index) => buildRow(request, index));
    if (rows.length) {
      table.replaceChildren(...rows);
    } else if (filtersActive()) {
      table.replaceChildren(stateRow('empty', 'Aucun résultat', 'Aucune demande ne correspond à ces filtres.', {
        label: 'Réinitialiser les filtres',
        run: () => { byId('request-status').value = ''; byId('mail-status').value = ''; offset = 0; loadRequests(); },
      }));
    } else {
      table.replaceChildren(stateRow('empty', 'Aucune demande', 'Les demandes envoyées depuis la page « Demander un film » apparaîtront ici.'));
    }
    byId('page-label').textContent = `Page ${Math.floor(offset / pageSize) + 1} · ${total} demandes`;
    byId('previous').disabled = offset <= 0;
    byId('next').disabled = offset + pageSize >= total;
  } catch (error) {
    if (seq !== loadSeq) return;
    if (/Authentification|Session/.test(error.message)) return location.assign('/connexion');
    showError(error.message);
    if (table.querySelector('.sk-row')) {
      table.replaceChildren(stateRow('err', 'Chargement impossible', 'La liste des demandes n’a pas pu être récupérée.', {
        label: 'Réessayer', run: () => loadRequests(),
      }));
    }
  } finally {
    if (seq === loadSeq) {
      wrap.classList.remove('is-loading');
      table.setAttribute('aria-busy', 'false');
      if (refresh) { refresh.classList.remove('is-spinning'); refresh.disabled = false; }
    }
  }
}

async function loadStats() {
  try {
    const data = await api('/api/admin/movie-requests/stats');
    const set = (id, value) => { const n = byId(id); if (n) n.textContent = String(value ?? 0); };
    set('stat-total', data.total);
    set('stat-pending', data.pending);
    set('stat-approved', data.approved);
    set('stat-rejected', data.rejected);
  } catch (error) {
    // ignore; list loading handles errors
  }
}

function openRequestRow(id) {
  const row = byId(`request-row-${id}`);
  if (row) {
    row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    row.classList.add('row-highlight');
    setTimeout(() => row.classList.remove('row-highlight'), 2200);
  } else {
    loadRequests();
  }
}

let eventSource = null;
const seenEvents = new Set();
function connectEvents() {
  if (eventSource || typeof EventSource === 'undefined') return;
  eventSource = new EventSource('/api/admin/movie-requests/events', { withCredentials: true });
  eventSource.addEventListener('open', () => { loadRequests(); loadStats(); });
  eventSource.addEventListener('movie-request-created', (event) => {
    let data = {};
    try { data = JSON.parse(event.data); } catch { return; }
    if (data.id && seenEvents.has(data.id)) return;
    if (data.id) seenEvents.add(data.id);
    UI.toast('info', `Nouvelle demande : « ${data.title || 'film'} »`, 6500, () => openRequestRow(data.id));
    loadRequests();
    loadStats();
  });
  eventSource.addEventListener('movie-request-updated', () => {
    loadRequests();
    loadStats();
  });
  eventSource.onerror = () => {
    // EventSource reconnects automatically; nothing to do here.
  };
}

async function init() {
  try {
    const data = await api('/api/auth/me');
    if (data.user.role !== 'admin') return location.assign('/');
    sessionStorage.setItem(csrfKey, data.csrfToken);
    byId('admin-user').textContent = `Connecté en tant que ${data.user.displayName}`;
    await loadRequests();
    await loadStats();
    connectEvents();
  } catch {
    location.assign('/connexion');
  }
}

byId('previous').addEventListener('click', () => { offset = Math.max(0, offset - pageSize); loadRequests(); window.scrollTo({ top: 0, behavior: 'smooth' }); });
byId('next').addEventListener('click', () => { offset += pageSize; loadRequests(); window.scrollTo({ top: 0, behavior: 'smooth' }); });
byId('request-status').addEventListener('change', () => { offset = 0; loadRequests(); });
byId('mail-status').addEventListener('change', () => { offset = 0; loadRequests(); });
byId('refresh').addEventListener('click', () => loadRequests());
byId('logout').addEventListener('click', async () => {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
  sessionStorage.removeItem(csrfKey);
  location.assign('/connexion');
});

init();
