'use strict';
const express = require('express');
const db = require('../db/pool');
const { ah, validate, HttpError } = require('../lib/http');
const { audit } = require('../lib/audit');
const { getPermissions, setPermission, CATALOG } = require('../services/permissions');
const { config } = require('../config');

const r = express.Router();
const SETTABLE = {
  theme: { type: 'string', enum: ['dark', 'light', 'system'] }, language: { type: 'string', enum: ['id', 'en'] },
  notifications: { type: 'object' }, default_provider: { type: 'string', enum: ['groq', 'opencode'] }, default_model: { type: 'string', max: 200 },
  auto_model_router: { type: 'boolean' }, agent_behavior: { type: 'object' }, context_settings: { type: 'object' }, computer_mode: { type: 'boolean' },
  execution_limits: { type: 'object' }, network_access: { type: 'boolean' }, github_push_mode: { type: 'string', enum: ['manual', 'auto_push', 'pull_request'] },
  commit_settings: { type: 'object' }, branch_settings: { type: 'object' },
};
const clamp = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };

r.get('/', ah(async (req, res) => res.json(await db.one('SELECT * FROM user_settings WHERE user_id=$1', [req.user.id]))));
r.patch('/', ah(async (req, res) => {
  const b = validate(req.body, SETTABLE);
  if (b.agent_behavior) b.agent_behavior = { maxIterations: clamp(b.agent_behavior.maxIterations, 1, config.limits.agentMaxIterations, 15), temperature: clamp(b.agent_behavior.temperature, 0, 1.5, 0.3), autoFix: b.agent_behavior.autoFix !== false };
  if (b.execution_limits) b.execution_limits = { timeoutMs: clamp(b.execution_limits.timeoutMs, 5000, 900000, 120000), memoryMb: clamp(b.execution_limits.memoryMb, 256, 4096, 1024), cpuSeconds: clamp(b.execution_limits.cpuSeconds, 5, 900, 120) };
  if (b.context_settings) b.context_settings = { maxHistoryMessages: clamp(b.context_settings.maxHistoryMessages, 2, 100, 30), maxFileChars: clamp(b.context_settings.maxFileChars, 2000, 400000, 60000) };
  if (b.commit_settings) b.commit_settings = { authorName: String(b.commit_settings.authorName || 'DEPAI Agent').slice(0, 100), messagePrefix: String(b.commit_settings.messagePrefix ?? '').slice(0, 50) };
  if (b.branch_settings) b.branch_settings = { prefix: String(b.branch_settings.prefix ?? 'depai/').replace(/[^\w./-]/g, '').slice(0, 50), protectDefault: b.branch_settings.protectDefault !== false };
  if (b.github_push_mode === 'auto_push' && req.body.confirmAutoPush !== true) throw new HttpError(400, 'Aktifkan Auto Push secara eksplisit dengan confirmAutoPush=true');
  const keys = Object.keys(b);
  if (!keys.length) throw new HttpError(400, 'Tidak ada perubahan');
  const sets = keys.map((k, i) => `${k}=$${i + 2}`).join(', ');
  const row = await db.one(`UPDATE user_settings SET ${sets} WHERE user_id=$1 RETURNING *`, [req.user.id, ...keys.map((k) => (typeof b[k] === 'object' ? JSON.stringify(b[k]) : b[k]))]);
  // Network master switch is mirrored into the tool registry permission
  if (b.network_access !== undefined) await setPermission(req.user.id, 'network', { enabled: b.network_access, level: b.network_access ? 'ask' : 'disabled' });
  await audit(req, 'settings.update', { details: { keys } });
  res.json(row);
}));
r.get('/permissions', ah(async (req, res) => res.json(await getPermissions(req.user.id))));
r.put('/permissions/:tool', ah(async (req, res) => {
  if (!CATALOG[req.params.tool]) throw new HttpError(404, 'Tool tidak dikenal');
  const b = validate(req.body, { enabled: { type: 'boolean' }, level: { type: 'string', enum: ['disabled', 'ask', 'auto'] }, timeoutMs: { type: 'number', min: 1000, max: 900000 }, workspaceAccess: { type: 'string', enum: ['project', 'read_only', 'none'] }, networkAccess: { type: 'boolean' } });
  const out = await setPermission(req.user.id, req.params.tool, b);
  await audit(req, 'permissions.update', { targetType: 'tool', targetId: req.params.tool, details: b });
  res.json(out);
}));
module.exports = r;
