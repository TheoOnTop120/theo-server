'use strict';

const body = document.body;
const csrfKey = 'theoCsrf';
const pageSize = 50;
let offset = 0;
let total = 0;

const byId = (id) => document.getElementById(id);
const cell = (text) => {
  const node = document.createElement('td');
  node.textContent = text || '—';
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
  box.textContent = message;
  box.hidden = false;
}

async function loadRequests() {
  byId('admin-msg').hidden = true;
  const params = new URLSearchParams({ limit: String(pageSize), offset: String(offset) });
  const requestStatus = byId('request-status').value;
  const mailStatus = byId('mail-status').value;
  if (requestStatus) params.set('requestStatus', requestStatus);
  if (mailStatus) params.set('mailStatus', mailStatus);

  try {
    const data = await api(`/api/admin/movie-requests?${params}`);
    total = data.total;
    const rows = data.requests.map((request) => {
      const row = document.createElement('tr');
      row.append(cell(new Date(request.created_at).toLocaleString('fr-FR')));
      row.append(cell(`${request.title}${request.year ? ` (${request.year})` : ''}`));
      row.append(cell(request.requester_name));
      row.append(cell(request.requester_email));
      const requestStatus = document.createElement('td');
      const statusSelect = document.createElement('select');
      for (const status of ['pending', 'approved', 'rejected', 'added']) {
        const option = document.createElement('option');
        option.value = status;
        option.textContent = status;
        option.selected = status === request.request_status;
        statusSelect.append(option);
      }
      statusSelect.addEventListener('change', async () => {
        try {
          await api(`/api/admin/movie-requests/${request.id}/status`, {
            method: 'POST', body: JSON.stringify({ status: statusSelect.value }),
          });
        } catch (error) { showError(error.message); }
      });
      requestStatus.append(statusSelect);
      row.append(requestStatus);
      row.append(cell(`${request.mail_status}${request.mail_error ? `: ${request.mail_error}` : ''}`));
      const action = document.createElement('td');
      if (request.mail_status === 'failed') {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn ghost';
        button.textContent = 'Retenter l’envoi';
        button.addEventListener('click', async () => {
          try {
            await api(`/api/admin/movie-requests/${request.id}/retry-mail`, { method: 'POST' });
            await loadRequests();
          } catch (error) { showError(error.message); }
        });
        action.append(button);
      } else {
        action.textContent = '—';
      }
      row.append(action);
      return row;
    });
    const table = byId('requests');
    if (rows.length) table.replaceChildren(...rows);
    else table.replaceChildren(Object.assign(document.createElement('tr'), { textContent: 'Aucune demande.' }));
    byId('page-label').textContent = `Page ${Math.floor(offset / pageSize) + 1} · ${total} demandes`;
    byId('previous').disabled = offset <= 0;
    byId('next').disabled = offset + pageSize >= total;
  } catch (error) {
    if (/Authentification|Session/.test(error.message)) return location.assign('/connexion');
    showError(error.message);
  }
}

async function init() {
  try {
    const data = await api('/api/auth/me');
    if (data.user.role !== 'admin') return location.assign('/');
    sessionStorage.setItem(csrfKey, data.csrfToken);
    byId('admin-user').textContent = data.user.displayName;
    await loadRequests();
  } catch {
    location.assign('/connexion');
  }
}

byId('previous').addEventListener('click', () => { offset = Math.max(0, offset - pageSize); loadRequests(); });
byId('next').addEventListener('click', () => { offset += pageSize; loadRequests(); });
byId('request-status').addEventListener('change', () => { offset = 0; loadRequests(); });
byId('mail-status').addEventListener('change', () => { offset = 0; loadRequests(); });
byId('logout').addEventListener('click', async () => {
  try { await api('/api/auth/logout', { method: 'POST' }); } catch {}
  sessionStorage.removeItem(csrfKey);
  location.assign('/connexion');
});

init();
