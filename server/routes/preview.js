'use strict';
/** Public preview router: /p/<token>/...  (token = HMAC-signed {project, user, exp}). */
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const db = require('../db/pool');
const { config } = require('../config');
const { executor } = require('../services/executorClient');
const { ah } = require('../lib/http');

const TTL = 2 * 3600 * 1000;
const k = () => crypto.createHmac('sha256', Buffer.from(config.encryptionKey, 'hex')).update('depai-preview').digest();
function sign(payload) {
  const body = Buffer.from(JSON.stringify({ ...payload, exp: Date.now() + TTL })).toString('base64url');
  return body + '.' + crypto.createHmac('sha256', k()).update(body).digest('base64url');
}
function verify(token) {
  const [body, sig] = String(token).split('.');
  if (!body || !sig) return null;
  const want = crypto.createHmac('sha256', k()).update(body).digest('base64url');
  if (want.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(want), Buffer.from(sig))) return null;
  const p = JSON.parse(Buffer.from(body, 'base64url').toString());
  return p.exp > Date.now() ? p : null;
}

const PREVIEW_CSP = "sandbox allow-scripts allow-forms allow-modals allow-popups; default-src * data: blob: 'unsafe-inline' 'unsafe-eval'";
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8' };

const r = express.Router();
r.use('/:token', ah(async (req, res, next) => {
  const t = verify(req.params.token);
  if (!t) return res.status(403).type('text/plain').send('Preview link kedaluwarsa. Buka ulang dari DEPAI.');
  const p = await db.one('SELECT id, workspace_id FROM projects WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL', [t.p, t.u]);
  if (!p) return res.status(404).type('text/plain').send('Project tidak ditemukan');
  req.previewProject = p;
  res.set({ 'Content-Security-Policy': PREVIEW_CSP, 'X-Frame-Options': 'SAMEORIGIN', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  next();
}));
r.all('/:token/proc/:pid*', ah(async (req, res) => {
  const p = req.previewProject;
  const sub = (req.params[0] || '/') + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '');
  const up = await executor.proxy(p.workspace_id, req.params.pid, sub.startsWith('/') ? sub : '/' + sub, { method: req.method, headers: { accept: req.get('accept') || '*/*', ...(req.get('content-type') ? { 'content-type': req.get('content-type') } : {}) }, body: ['GET', 'HEAD'].includes(req.method) ? undefined : req, duplex: 'half', redirect: 'manual' });
  res.status(up.status);
  for (const h of ['content-type', 'location']) { const v = up.headers.get(h); if (v) res.set(h, v); }
  res.send(Buffer.from(await up.arrayBuffer()));
}));
r.get('/:token*', ah(async (req, res) => {
  const p = req.previewProject;
  let rel = (req.params[0] || '/').replace(/^\//, '') || 'index.html';
  if (rel.endsWith('/')) rel += 'index.html';
  try { rel = decodeURIComponent(rel); } catch { return res.status(400).end(); }
  const up = await executor.raw(p.workspace_id, rel).catch(() => null);
  if (!up) return res.status(404).type('text/plain').send('Not found: ' + rel);
  res.type(MIME[path.extname(rel).toLowerCase()] || 'application/octet-stream').send(Buffer.from(await up.arrayBuffer()));
}));

module.exports = r;
module.exports.sign = sign;
module.exports.verify = verify;
