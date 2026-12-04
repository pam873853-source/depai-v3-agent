'use strict';
const { config } = require('../config');
const { HttpError } = require('../lib/http');

let baseUrl = config.executor.url;
function setBaseUrl(u) { baseUrl = u; }
function getBaseUrl() { return baseUrl; }

async function call(method, path, { json, body, query, headers = {}, raw = false, signal } = {}) {
  if (!baseUrl) throw new HttpError(503, 'Execution service belum dikonfigurasi. Mode Agent/Computer butuh Execution Service: set EXECUTOR_URL + EXECUTOR_TOKEN (di Vercel, executor harus dideploy terpisah — lihat README).');
  const url = new URL(baseUrl.replace(/\/$/, '') + path);
  if (query) for (const [k, v] of Object.entries(query)) if (v !== undefined) url.searchParams.set(k, String(v));
  let res;
  try {
    res = await fetch(url, {
      method, signal,
      headers: { authorization: `Bearer ${config.executor.token}`, ...(json !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
      body: json !== undefined ? JSON.stringify(json) : body,
      duplex: body ? 'half' : undefined,
    });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new HttpError(503, `Execution service tidak dapat dihubungi (${e.cause?.code || e.cause?.errors?.[0]?.code || e.message}). Pastikan executor berjalan dan EXECUTOR_URL benar.`);
  }
  if (raw) { if (!res.ok) throw new HttpError(res.status, (await res.json().catch(() => ({}))).error || res.statusText); return res; }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) throw new HttpError(503, 'Execution service menolak token (EXECUTOR_TOKEN di backend dan executor harus sama).');
  if (!res.ok) throw new HttpError(res.status, data.error || `executor ${res.status}`);
  return data;
}
const ws = (id) => `/ws/${encodeURIComponent(id)}`;
const executor = {
  health: () => (baseUrl ? fetch(baseUrl.replace(/\/$/, '') + '/health').then((r) => r.json()) : Promise.reject(new Error('EXECUTOR_URL belum diatur'))),
  info: () => call('GET', '/info'),
  init: (id) => call('POST', ws(id) + '/init', { json: {} }),
  destroy: (id) => call('DELETE', ws(id)),
  tree: (id) => call('GET', ws(id) + '/tree'),
  list: (id, path) => call('GET', ws(id) + '/list', { query: { path } }),
  read: (id, path) => call('GET', ws(id) + '/file', { query: { path } }),
  raw: (id, path) => call('GET', ws(id) + '/raw', { query: { path }, raw: true }),
  write: (id, path, content, encoding) => call('PUT', ws(id) + '/file', { json: { path, content, encoding } }),
  edit: (id, path, old_string, new_string, replace_all) => call('PATCH', ws(id) + '/file', { json: { path, old_string, new_string, replace_all } }),
  remove: (id, path) => call('DELETE', ws(id) + '/file', { query: { path } }),
  mkdir: (id, path) => call('POST', ws(id) + '/mkdir', { json: { path } }),
  rename: (id, from, to) => call('POST', ws(id) + '/rename', { json: { from, to } }),
  search: (id, q) => call('GET', ws(id) + '/search', { query: { q } }),
  snapshot: (id) => call('GET', ws(id) + '/snapshot'),
  restore: (id, files, clean = true) => call('POST', ws(id) + '/restore', { json: { files, clean } }),
  classify: (id, command) => call('POST', ws(id) + '/classify', { json: { command } }),
  exec: (id, opts, signal) => call('POST', ws(id) + '/exec', { json: opts, signal }),
  execStream: (id, opts, signal) => call('POST', ws(id) + '/exec', { json: opts, query: { stream: 1 }, raw: true, signal }),
  git: (id, opts) => call('POST', ws(id) + '/git', { json: opts }),
  startProc: (id, command) => call('POST', ws(id) + '/proc', { json: { command } }),
  listProc: (id) => call('GET', ws(id) + '/proc'),
  procLogs: (id, pid, since) => call('GET', ws(id) + `/proc/${pid}/logs`, { query: { since } }),
  stopProc: (id, pid) => call('DELETE', ws(id) + `/proc/${pid}`),
  proxy: (id, pid, path, init) => fetch(baseUrl.replace(/\/$/, '') + ws(id) + `/proc/${pid}/proxy` + path, { ...init, headers: { ...(init?.headers || {}), authorization: `Bearer ${config.executor.token}` } }),
  importZip: (id, buffer, query) => call('POST', ws(id) + '/zip/import', { body: buffer, headers: { 'content-type': 'application/zip' }, query }),
  exportZip: (id, name) => call('GET', ws(id) + '/zip/export', { query: { name }, raw: true }),
};
module.exports = { executor, setBaseUrl, getBaseUrl };
