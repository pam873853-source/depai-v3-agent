'use strict';
require('dotenv').config({ quiet: true });
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.EXECUTOR_WORKSPACES = fs.mkdtempSync(path.join(os.tmpdir(), 'depai-test-ws-'));
const { config } = require('../server/config');
config.executor.workspaces = process.env.EXECUTOR_WORKSPACES;

let booted;
async function boot() {
  if (booted) return booted;
  const { migrate } = require('../server/db/migrate');
  await migrate();
  const { createExecutor } = require('../executor/server');
  const { app: ex } = createExecutor({ root: config.executor.workspaces, token: config.executor.token, sandbox: config.executor.sandbox });
  const exSrv = await new Promise((r) => { const s = ex.listen(0, '127.0.0.1', () => r(s)); });
  require('../server/services/executorClient').setBaseUrl(`http://127.0.0.1:${exSrv.address().port}`);
  const app = require('../server/app').createApp();
  const srv = await new Promise((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  booted = { base, close: async () => { srv.close(); exSrv.close(); srv.closeAllConnections?.(); exSrv.closeAllConnections?.(); await require('../server/db/pool').getPool().end(); } };
  return booted;
}

/** Cookie-jar HTTP client that mimics the browser (cookie + CSRF header). */
function client(base) {
  let cookie = ''; let csrf = '';
  async function req(method, p, body, { raw, headers = {} } = {}) {
    const h = { ...headers };
    if (cookie) h.cookie = cookie;
    if (csrf && method !== 'GET') h['x-csrf-token'] = csrf;
    let b;
    if (Buffer.isBuffer(body)) { b = body; h['content-type'] = h['content-type'] || 'application/zip'; }
    else if (body instanceof FormData) b = body;
    else if (body !== undefined) { b = JSON.stringify(body); h['content-type'] = 'application/json'; }
    const res = await fetch(base + p, { method, headers: h, body: b, redirect: 'manual' });
    const sc = res.headers.getSetCookie?.() || [];
    for (const c of sc) { const kv = c.split(';')[0]; if (kv.startsWith('depai_sid=')) cookie = kv.endsWith('=') ? '' : kv; }
    if (raw) return res;
    const text = await res.text();
    let data; try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  }
  return {
    req, get: (p, o) => req('GET', p, undefined, o), post: (p, b, o) => req('POST', p, b, o), put: (p, b) => req('PUT', p, b), patch: (p, b) => req('PATCH', p, b), del: (p, b) => req('DELETE', p, b),
    async refreshCsrf() { const r = await req('GET', '/api/auth/me'); csrf = r.data?.csrfToken || ''; return r; },
    setCsrf(v) { csrf = v; }, get cookie() { return cookie; },
  };
}
async function sseEvents(res) {
  const text = await res.text();
  return text.split('\n\n').filter(Boolean).map((blk) => {
    const ev = (blk.match(/^event: (.*)$/m) || [])[1]; const d = (blk.match(/^data: (.*)$/m) || [])[1];
    return { event: ev, data: d ? JSON.parse(d) : null };
  }).filter((e) => e.event);
}
const uniq = () => `t${Date.now()}${Math.random().toString(36).slice(2, 7)}@test.local`;
module.exports = { boot, client, sseEvents, uniq };
