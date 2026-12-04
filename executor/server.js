'use strict';
/**
 * DEPAI Execution Service — runs separately from the web app (required on Vercel).
 * Auth: `Authorization: Bearer <EXECUTOR_TOKEN>` (shared secret with the backend only; never exposed to browsers).
 * Deploy with executor/Dockerfile on a VM / container host (Fly.io, Railway, Render, VPS...).
 */
require('dotenv').config();
const express = require('express');
const http = require('http');
const crypto = require('crypto');
const { Sandbox, SandboxError } = require('./sandbox');

function createExecutor({ root, token, sandbox = 'auto', allowlist } = {}) {
  if (!token || token.length < 16) throw new Error('EXECUTOR_TOKEN must be at least 16 characters');
  const sb = new Sandbox({ root, sandbox, allowlist });
  const app = express();
  app.disable('x-powered-by');

  app.get('/health', (_req, res) => res.json({ ok: true, sandbox: sb.mode, root: undefined, node: process.version }));

  app.use((req, res, next) => {
    const h = req.get('authorization') || '';
    const given = Buffer.from(h.replace(/^Bearer\s+/i, ''));
    const want = Buffer.from(token);
    if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) return res.status(401).json({ error: 'unauthorized' });
    next();
  });

  const json = express.json({ limit: '25mb' });
  const raw = express.raw({ type: '*/*', limit: `${parseInt(process.env.MAX_UPLOAD_MB || '50', 10)}mb` });
  const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  const W = (req) => req.params.ws;

  app.get('/info', (_req, res) => res.json({ sandbox: sb.mode, allowlist: [...sb.allowlist] }));
  app.post('/ws/:ws/init', ah(async (req, res) => { await sb.init(W(req)); res.json({ ok: true }); }));
  app.delete('/ws/:ws', ah(async (req, res) => { await sb.destroy(W(req)); res.json({ ok: true }); }));
  app.get('/ws/:ws/tree', ah(async (req, res) => res.json(await sb.tree(W(req)))));
  app.get('/ws/:ws/list', ah(async (req, res) => res.json(await sb.list(W(req), req.query.path || '.'))));
  app.get('/ws/:ws/file', ah(async (req, res) => res.json(await sb.read(W(req), String(req.query.path || '')))));
  app.get('/ws/:ws/raw', ah(async (req, res) => { res.type('application/octet-stream').send(await sb.readBuffer(W(req), String(req.query.path || ''))); }));
  app.put('/ws/:ws/file', json, ah(async (req, res) => res.json(await sb.write(W(req), req.body.path, req.body.content, { encoding: req.body.encoding }))));
  app.patch('/ws/:ws/file', json, ah(async (req, res) => res.json(await sb.edit(W(req), req.body.path, req.body.old_string, req.body.new_string, { replaceAll: !!req.body.replace_all }))));
  app.delete('/ws/:ws/file', ah(async (req, res) => res.json(await sb.remove(W(req), String(req.query.path || '')))));
  app.post('/ws/:ws/mkdir', json, ah(async (req, res) => res.json(await sb.mkdir(W(req), req.body.path))));
  app.post('/ws/:ws/rename', json, ah(async (req, res) => res.json(await sb.rename(W(req), req.body.from, req.body.to))));
  app.get('/ws/:ws/search', ah(async (req, res) => res.json(await sb.search(W(req), String(req.query.q || '')))));
  app.get('/ws/:ws/snapshot', ah(async (req, res) => res.json(await sb.snapshot(W(req)))));
  app.post('/ws/:ws/restore', json, ah(async (req, res) => res.json(await sb.restore(W(req), req.body.files || [], { clean: req.body.clean !== false }))));
  app.post('/ws/:ws/classify', json, ah(async (req, res) => res.json({ argv: sb.parse(req.body.command), ...sb.classify(sb.parse(req.body.command)) })));

  // Run to completion (JSON) or stream NDJSON when ?stream=1
  app.post('/ws/:ws/exec', json, ah(async (req, res) => {
    const { command, timeoutMs = 120000, network = false, memoryMb = 2048, cpuSeconds = 120, cwd = '.' } = req.body || {};
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    if (req.query.stream === '1') {
      res.set('Content-Type', 'application/x-ndjson');
      const r = await sb.exec(W(req), command, { timeoutMs: Math.min(timeoutMs, 900000), network, memoryMb, cpuSeconds, cwd, signal: ac.signal,
        onData: (stream, text) => res.write(JSON.stringify({ type: 'data', stream, text }) + '\n') });
      res.end(JSON.stringify({ type: 'exit', ...r, stdout: undefined, stderr: undefined }) + '\n');
    } else {
      res.json(await sb.exec(W(req), command, { timeoutMs: Math.min(timeoutMs, 900000), network, memoryMb, cpuSeconds, cwd, signal: ac.signal }));
    }
  }));

  // Git with short-lived token injected via env (never written to disk / .git/config / args)
  app.post('/ws/:ws/git', json, ah(async (req, res) => {
    const { args = [], token, timeoutMs = 180000, network = true } = req.body || {};
    if (!Array.isArray(args) || !args.every((a) => typeof a === 'string')) throw new SandboxError(400, 'args tidak valid');
    const env = { GIT_TERMINAL_PROMPT: '0', GIT_AUTHOR_NAME: req.body.authorName || 'DEPAI Agent', GIT_AUTHOR_EMAIL: req.body.authorEmail || 'agent@depai.dev',
      GIT_COMMITTER_NAME: req.body.authorName || 'DEPAI Agent', GIT_COMMITTER_EMAIL: req.body.authorEmail || 'agent@depai.dev' };
    if (token) Object.assign(env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
      GIT_CONFIG_VALUE_0: 'AUTHORIZATION: basic ' + Buffer.from('x-access-token:' + token).toString('base64') });
    const r = await sb.exec(W(req), [['git', ...args]], { timeoutMs, network, env, cwd: req.body.cwd || '.' });
    if (token) { r.stdout = r.stdout.split(token).join('***'); r.stderr = r.stderr.split(token).join('***'); }
    res.json(r);
  }));

  app.post('/ws/:ws/proc', json, ah(async (req, res) => res.json(sb.startProcess(W(req), req.body.command, { memoryMb: req.body.memoryMb }))));
  app.get('/ws/:ws/proc', (req, res) => res.json(sb.listProcesses(W(req))));
  app.get('/ws/:ws/proc/:pid/logs', ah(async (req, res) => { const p = sb.getProcess(W(req), req.params.pid); const since = Number(req.query.since || 0); res.json({ ...sb.procInfo(p), logs: p.logs.filter((l) => l.t > since) }); }));
  app.delete('/ws/:ws/proc/:pid', ah(async (req, res) => res.json(sb.stopProcess(W(req), req.params.pid))));
  // Reverse proxy to a running preview process
  app.all('/ws/:ws/proc/:pid/proxy*', (req, res, next) => {
    let p; try { p = sb.getProcess(W(req), req.params.pid); } catch (e) { return next(e); }
    const target = req.originalUrl.replace(/^\/ws\/[^/]+\/proc\/[^/]+\/proxy/, '') || '/';
    const up = http.request({ host: '127.0.0.1', port: p.port, method: req.method, path: target, headers: (() => { const hd = { ...req.headers, host: `127.0.0.1:${p.port}` }; delete hd.authorization; delete hd.cookie; for (const k of Object.keys(hd)) if (hd[k] === undefined || hd[k] === '') delete hd[k]; return hd; })() }, (r) => {
      res.status(r.statusCode); for (const [k, v] of Object.entries(r.headers)) if (v !== undefined) res.setHeader(k, v); r.pipe(res);
    });
    up.on('error', () => res.status(502).json({ error: `Preview server belum siap di port ${p.port}` }));
    req.pipe(up);
  });

  app.post('/ws/:ws/zip/import', raw, ah(async (req, res) => res.json(await sb.importZip(W(req), req.body, {
    maxEntries: Number(req.query.maxEntries || 5000), maxUncompressed: Number(req.query.maxUncompressed || 300 * 1024 * 1024), clean: req.query.clean === '1' }))));
  app.get('/ws/:ws/zip/export', ah(async (req, res) => {
    const r = await sb.exportZip(W(req), { name: String(req.query.name || 'project').replace(/[^\w.-]/g, '_') });
    res.set({ 'Content-Type': 'application/zip', 'X-Files': String(r.files), 'X-Excluded': encodeURIComponent(JSON.stringify(r.excluded.slice(0, 50))) }).send(r.buffer);
  }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    const status = err.status || (err.type === 'entity.too.large' ? 413 : 500);
    if (status >= 500) console.error('[executor]', err);
    res.status(status).json({ error: err.message });
  });
  return { app, sandbox: sb };
}

if (require.main === module) {
  const port = parseInt(process.env.EXECUTOR_PORT || '4100', 10);
  const { app, sandbox } = createExecutor({ root: process.env.EXECUTOR_WORKSPACES || './.workspaces', token: process.env.EXECUTOR_TOKEN, sandbox: process.env.EXECUTOR_SANDBOX || 'auto' });
  app.listen(port, process.env.EXECUTOR_HOST || '0.0.0.0', () => console.log(`[executor] listening on :${port} (sandbox=${sandbox.mode})`));
}
module.exports = { createExecutor };
