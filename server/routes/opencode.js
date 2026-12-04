'use strict';
const express = require('express');
const db = require('../db/pool');
const { ah, validate, HttpError, assertUuid } = require('../lib/http');
const opencode = require('../services/opencode');
const groq = require('../services/groq');
const projects = require('../services/projects');

const r = express.Router();
r.get('/status', ah(async (_req, res) => res.json(await opencode.health())));
r.get('/providers', ah(async (req, res) => {
  const h = await opencode.health();
  if (!h.available) return res.json({ available: false, error: h.error, providers: [] });
  res.json({ available: true, ...(await opencode.providers()) });
}));
/** Push the user's Groq key into OpenCode's auth store so OpenCode can use Groq models. */
r.post('/connect-groq', ah(async (req, res) => {
  const k = await groq.getGroqKey(req.user.id);
  await opencode.setProviderKey('groq', k.key);
  res.json({ ok: true, provider: 'groq' });
}));
r.get('/sessions', ah(async (req, res) => {
  res.json(await db.many(`SELECT s.id, s.opencode_session_id, s.provider_id, s.model_id, s.status, s.created_at, p.name AS project_name, s.project_id, left(s.last_output, 500) AS last_output
    FROM opencode_sessions s LEFT JOIN projects p ON p.id=s.project_id WHERE s.user_id=$1 ORDER BY s.created_at DESC LIMIT 50`, [req.user.id]));
}));
async function sess(req) {
  assertUuid(req.params.id);
  const s = await db.one('SELECT * FROM opencode_sessions WHERE id=$1 AND user_id=$2', [req.params.id, req.user.id]);
  if (!s) throw new HttpError(404, 'Session tidak ditemukan');
  return s;
}
r.get('/sessions/:id/messages', ah(async (req, res) => { const s = await sess(req); res.json(await opencode.messages(s.directory, s.opencode_session_id)); }));
r.get('/sessions/:id/diff', ah(async (req, res) => { const s = await sess(req); res.json(await opencode.diff(s.directory, s.opencode_session_id)); }));
r.post('/sessions/:id/abort', ah(async (req, res) => { const s = await sess(req); await opencode.abort(s.directory, s.opencode_session_id); await db.query(`UPDATE opencode_sessions SET status='idle' WHERE id=$1`, [s.id]); res.json({ ok: true }); }));
r.post('/permission/:requestId', ah(async (req, res) => {
  const b = validate(req.body, { reply: { type: 'string', enum: ['once', 'always', 'reject'], required: true }, projectId: { type: 'string', required: true } });
  const p = await projects.getProject(req.user.id, assertUuid(b.projectId));
  res.json(await opencode.replyPermission(opencode.dirFor(p.workspace_id), req.params.requestId, b.reply));
}));
module.exports = r;
