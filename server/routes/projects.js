'use strict';
const express = require('express');
const path = require('path');
const db = require('../db/pool');
const { ah, validate, HttpError, assertUuid } = require('../lib/http');
const { openSse } = require('../lib/sse');
const { audit } = require('../lib/audit');
const projects = require('../services/projects');
const templates = require('../services/templates');
const { executor } = require('../services/executorClient');
const { getPermissions, permissionForCommand } = require('../services/permissions');
const { config } = require('../config');

const r = express.Router();
const load = async (req) => { const p = await projects.getProject(req.user.id, assertUuid(req.params.id)); return p; };

r.get('/templates', (_req, res) => res.json(templates.list()));
r.get('/', ah(async (req, res) => {
  res.json(await db.many(`SELECT p.id, p.name, p.description, p.source, p.template, p.current_version, p.file_count, p.updated_at, p.created_at,
      gc.branch AS github_branch, gr.full_name AS github_repo
    FROM projects p LEFT JOIN github_connections gc ON gc.project_id=p.id LEFT JOIN github_repositories gr ON gr.id=gc.repository_id
    WHERE p.user_id=$1 AND p.deleted_at IS NULL ORDER BY p.updated_at DESC`, [req.user.id]));
}));
r.post('/', ah(async (req, res) => {
  const b = validate(req.body, { name: { type: 'string', required: true, min: 1, max: 120 }, description: { type: 'string', max: 1000 }, template: { type: 'string', max: 50 } });
  if (b.template && !templates.get(b.template)) throw new HttpError(400, 'Template tidak dikenal');
  const p = await projects.createProject(req.user.id, { name: b.name, description: b.description, template: b.template, source: b.template ? 'template' : 'blank' });
  await audit(req, 'project.create', { targetType: 'project', targetId: p.id, details: { template: b.template } });
  res.status(201).json(p);
}));
r.get('/:id', ah(async (req, res) => {
  const p = await load(req);
  await projects.ensureWorkspace(p);
  await db.query('UPDATE projects SET last_opened_at=now() WHERE id=$1', [p.id]);
  const conn = await db.one(`SELECT gc.*, gr.full_name, gr.default_branch, gr.html_url FROM github_connections gc JOIN github_repositories gr ON gr.id=gc.repository_id WHERE gc.project_id=$1`, [p.id]);
  res.json({ ...p, workspace_id: undefined, github: conn });
}));
r.patch('/:id', ah(async (req, res) => {
  const p = await load(req);
  const b = validate(req.body, { name: { type: 'string', min: 1, max: 120 }, description: { type: 'string', max: 1000 } });
  res.json(await db.one('UPDATE projects SET name=COALESCE($2,name), description=COALESCE($3,description) WHERE id=$1 RETURNING id, name, description', [p.id, b.name || null, b.description ?? null]));
}));
r.delete('/:id', ah(async (req, res) => {
  const p = await load(req);
  if (req.body?.confirm !== p.name) throw new HttpError(400, 'Konfirmasi: kirim {"confirm": "<nama project>"} untuk menghapus');
  await db.query('UPDATE projects SET deleted_at=now() WHERE id=$1', [p.id]);
  await executor.destroy(p.workspace_id).catch(() => {});
  await audit(req, 'project.delete', { targetType: 'project', targetId: p.id });
  res.json({ ok: true });
}));

// ---------- files ----------
r.get('/:id/tree', ah(async (req, res) => { const p = await load(req); const t = await executor.tree(p.workspace_id); res.json({ ...t, entries: t.entries.filter((e) => e.path !== '.home' && !e.path.startsWith('.home/')) }); }));
r.get('/:id/file', ah(async (req, res) => { const p = await load(req); res.json(await executor.read(p.workspace_id, String(req.query.path || ''))); }));
r.get('/:id/download', ah(async (req, res) => {
  const p = await load(req);
  const rel = String(req.query.path || '');
  const up = await executor.raw(p.workspace_id, rel);
  res.set({ 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${path.basename(rel).replace(/[^\w.-]/g, '_')}"` });
  res.send(Buffer.from(await up.arrayBuffer()));
}));
r.put('/:id/file', ah(async (req, res) => {
  const p = await load(req);
  const b = validate(req.body, { path: { type: 'string', required: true, max: 500 }, content: { type: 'string', max: 5 * 1024 * 1024, trim: false, default: '' } });
  const perms = await getPermissions(req.user.id);
  if (perms.file_write.workspaceAccess === 'read_only') throw new HttpError(403, 'Workspace read-only');
  const out = await executor.write(p.workspace_id, b.path, b.content);
  await db.query('UPDATE projects SET updated_at=now() WHERE id=$1', [p.id]);
  res.json(out);
}));
r.post('/:id/mkdir', ah(async (req, res) => { const p = await load(req); const b = validate(req.body, { path: { type: 'string', required: true, max: 500 } }); res.json(await executor.mkdir(p.workspace_id, b.path)); }));
r.post('/:id/rename', ah(async (req, res) => { const p = await load(req); const b = validate(req.body, { from: { type: 'string', required: true }, to: { type: 'string', required: true } }); res.json(await executor.rename(p.workspace_id, b.from, b.to)); }));
r.delete('/:id/file', ah(async (req, res) => {
  const p = await load(req);
  const rel = String(req.query.path || '');
  if (req.query.confirm !== 'true') throw new HttpError(400, 'Penghapusan memerlukan konfirmasi (confirm=true)');
  const out = await executor.remove(p.workspace_id, rel);
  await audit(req, 'project.file_delete', { targetType: 'project', targetId: p.id, details: { path: rel } });
  res.json(out);
}));
r.get('/:id/search', ah(async (req, res) => { const p = await load(req); res.json(await executor.search(p.workspace_id, String(req.query.q || '').slice(0, 200))); }));

// ---------- terminal (user-initiated, streamed) ----------
r.post('/:id/terminal', ah(async (req, res) => {
  const p = await load(req);
  const b = validate(req.body, { command: { type: 'string', required: true, max: 4000, trim: false }, cwd: { type: 'string', max: 500, default: '.' } });
  const perms = await getPermissions(req.user.id);
  const settings = await db.one('SELECT execution_limits FROM user_settings WHERE user_id=$1', [req.user.id]);
  const c = await executor.classify(p.workspace_id, b.command);
  const key = permissionForCommand(c.argv);
  const perm = perms[key];
  if (!perms.terminal.enabled || perms.terminal.level === 'disabled') throw new HttpError(403, 'Terminal Access dinonaktifkan di Settings → Agent');
  if (!perm.enabled || perm.level === 'disabled') throw new HttpError(403, `Tool "${perm.label}" dinonaktifkan`);
  const network = c.needsNetwork && perms.network.enabled && perms.network.level !== 'disabled';
  let term = await db.one('SELECT id FROM terminals WHERE project_id=$1 ORDER BY created_at LIMIT 1', [p.id]);
  if (!term) term = await db.one(`INSERT INTO terminals (user_id, project_id) VALUES ($1,$2) RETURNING id`, [req.user.id, p.id]);
  const sse = openSse(res);
  const ac = new AbortController();
  res.on('close', () => ac.abort());
  sse.send('start', { command: b.command, network, sandbox: true, permission: key });
  let exit = null; let out = ''; let err = '';
  try {
    const lim = settings?.execution_limits || {};
    const up = await executor.execStream(p.workspace_id, { command: b.command, cwd: b.cwd, network, timeoutMs: Math.min(perm.timeoutMs || 120000, lim.timeoutMs || 900000), memoryMb: lim.memoryMb || 2048, cpuSeconds: lim.cpuSeconds || 120 }, ac.signal);
    const reader = up.body.getReader(); const dec = new TextDecoder(); let buf = '';
    for (;;) {
      const { value, done } = await reader.read(); if (done) break;
      buf += dec.decode(value, { stream: true }); let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1); if (!line) continue;
        const ev = JSON.parse(line);
        if (ev.type === 'data') { sse.send('data', { stream: ev.stream, text: ev.text }); if (ev.stream === 'stdout') out += ev.text; else err += ev.text; }
        else if (ev.type === 'exit') exit = ev;
      }
    }
  } catch (e) { if (!ac.signal.aborted) sse.send('data', { stream: 'stderr', text: e.message + '\n' }); err += e.message; }
  await db.query(`INSERT INTO terminal_logs (terminal_id, source, command, exit_code, stdout, stderr, duration_ms) VALUES ($1,'user',$2,$3,$4,$5,$6)`,
    [term.id, b.command, exit?.exitCode ?? null, out.slice(-20000), err.slice(-20000), exit?.durationMs ?? null]);
  sse.send('exit', { exitCode: exit?.exitCode ?? 1, durationMs: exit?.durationMs, timedOut: exit?.timedOut });
  sse.end();
}));
r.get('/:id/terminal/history', ah(async (req, res) => {
  const p = await load(req);
  res.json(await db.many(`SELECT l.id, l.source, l.command, l.exit_code, l.duration_ms, l.created_at, left(l.stdout, 4000) AS stdout, left(l.stderr, 4000) AS stderr
    FROM terminal_logs l JOIN terminals t ON t.id=l.terminal_id WHERE t.project_id=$1 ORDER BY l.created_at DESC LIMIT 100`, [p.id]));
}));

// ---------- background processes & preview ----------
r.get('/:id/processes', ah(async (req, res) => { const p = await load(req); res.json(await executor.listProc(p.workspace_id)); }));
r.post('/:id/processes', ah(async (req, res) => {
  const p = await load(req);
  const perms = await getPermissions(req.user.id);
  if (!perms.project_preview.enabled || perms.project_preview.level === 'disabled') throw new HttpError(403, 'Project Preview dinonaktifkan');
  const b = validate(req.body, { command: { type: 'string', required: true, max: 500 } });
  const proc = await executor.startProc(p.workspace_id, b.command);
  res.status(201).json({ ...proc, previewUrl: `/p/${require('./preview').sign({ p: p.id, u: req.user.id })}/proc/${proc.pid}/` });
}));
r.get('/:id/processes/:pid/logs', ah(async (req, res) => { const p = await load(req); res.json(await executor.procLogs(p.workspace_id, req.params.pid, req.query.since)); }));
r.delete('/:id/processes/:pid', ah(async (req, res) => { const p = await load(req); res.json(await executor.stopProc(p.workspace_id, req.params.pid)); }));

// Preview URLs use a short-lived HMAC token (sandboxed iframes have an opaque origin and do not send session cookies).
r.get('/:id/preview-token', ah(async (req, res) => {
  const p = await load(req);
  const token = require('./preview').sign({ p: p.id, u: req.user.id });
  res.json({ token, staticUrl: `/p/${token}/`, processBase: `/p/${token}/proc/` });
}));

// ---------- export & versions ----------
r.get('/:id/export', ah(async (req, res) => {
  const p = await load(req);
  const perms = await getPermissions(req.user.id);
  if (!perms.zip_create.enabled || perms.zip_create.level === 'disabled') throw new HttpError(403, 'ZIP Create dinonaktifkan');
  const name = p.name.replace(/[^\w.-]+/g, '-').replace(/^-|-$/g, '') || 'project';
  const up = await executor.exportZip(p.workspace_id, name);
  await audit(req, 'project.export_zip', { targetType: 'project', targetId: p.id, details: { files: up.headers.get('x-files') } });
  res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${name}.zip"`, 'X-Files': up.headers.get('x-files') || '0' });
  res.send(Buffer.from(await up.arrayBuffer()));
}));
r.post('/:id/import-zip', express.raw({ type: ['application/zip', 'application/octet-stream'], limit: `${config.limits.maxUploadMb}mb` }), ah(async (req, res) => {
  const p = await load(req);
  if (!Buffer.isBuffer(req.body) || req.body.slice(0, 2).toString('hex') !== '504b') throw new HttpError(400, 'Body harus file ZIP');
  const { importZipAsProject } = require('./chat');
  res.json(await importZipAsProject(req, req.body, String(req.query.filename || 'upload.zip'), p.id));
}));
r.get('/:id/versions', ah(async (req, res) => {
  const p = await load(req);
  res.json(await db.many('SELECT id, version, message, created_by, files_created, files_changed, files_deleted, created_at, jsonb_array_length(manifest) AS file_count FROM project_versions WHERE project_id=$1 ORDER BY version DESC', [p.id]));
}));
r.post('/:id/versions', ah(async (req, res) => {
  const p = await load(req);
  const b = validate(req.body, { message: { type: 'string', max: 500, default: 'Manual snapshot' } });
  res.status(201).json(await projects.saveVersion(p, { message: b.message, createdBy: 'user' }));
}));
r.post('/:id/versions/:version/restore', ah(async (req, res) => {
  const p = await load(req);
  const v = parseInt(req.params.version, 10); if (!Number.isInteger(v)) throw new HttpError(400, 'Versi tidak valid');
  const out = await projects.restoreVersion(p, v);
  await audit(req, 'project.restore', { targetType: 'project', targetId: p.id, details: { version: v } });
  res.json(out);
}));

module.exports = r;
