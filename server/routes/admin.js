'use strict';
/** Admin panel API (role=admin only, mounted behind requireAuth + requireRole('admin')). */
const express = require('express');
const db = require('../db/pool');
const { ah, validate, HttpError, assertUuid } = require('../lib/http');
const { audit } = require('../lib/audit');
const maintenance = require('../services/maintenance');

const r = express.Router();

r.get('/overview', ah(async (_req, res) => {
  const s = await db.one(`SELECT
    (SELECT count(*) FROM users WHERE deleted_at IS NULL)::int AS users,
    (SELECT count(*) FROM users WHERE deleted_at IS NULL AND status='suspended')::int AS suspended,
    (SELECT count(*) FROM users WHERE deleted_at IS NULL AND created_at > now() - interval '7 days')::int AS new_users_7d,
    (SELECT count(DISTINCT user_id) FROM user_sessions WHERE revoked_at IS NULL AND expires_at > now() AND last_seen_at > now() - interval '15 minutes')::int AS online,
    (SELECT count(*) FROM conversations WHERE deleted_at IS NULL)::int AS conversations,
    (SELECT count(*) FROM projects WHERE deleted_at IS NULL)::int AS projects,
    (SELECT count(*) FROM agent_tasks WHERE created_at > now() - interval '24 hours')::int AS agent_tasks_24h`);
  res.json({ stats: s, maintenance: await maintenance.get(true) });
}));

r.get('/maintenance', ah(async (_req, res) => res.json(await maintenance.get(true))));
r.put('/maintenance', ah(async (req, res) => {
  const b = validate(req.body, { enabled: { type: 'boolean', required: true }, message: { type: 'string', max: 500 } });
  const m = await maintenance.set(b, req.user);
  await audit(req, m.enabled ? 'admin.maintenance_on' : 'admin.maintenance_off', { details: { message: m.message } });
  res.json(m);
}));

r.get('/users', ah(async (req, res) => {
  const q = String(req.query.q || '').trim().slice(0, 100);
  const rows = await db.many(`SELECT id, email, name, role, status, avatar_url, created_at, last_login_at,
      (SELECT count(*) FROM conversations c WHERE c.user_id=u.id AND c.deleted_at IS NULL)::int AS conversations,
      (SELECT count(*) FROM projects p WHERE p.user_id=u.id AND p.deleted_at IS NULL)::int AS projects
    FROM users u WHERE deleted_at IS NULL AND ($1 = '' OR email ILIKE '%'||$1||'%' OR name ILIKE '%'||$1||'%')
    ORDER BY created_at DESC LIMIT 200`, [q]);
  res.json(rows);
}));
r.patch('/users/:id', ah(async (req, res) => {
  const id = assertUuid(req.params.id);
  const b = validate(req.body, { role: { type: 'string', enum: ['user', 'admin'] }, status: { type: 'string', enum: ['active', 'suspended'] } });
  if (id === req.user.id) throw new HttpError(400, 'Tidak bisa mengubah role/status akun sendiri');
  const u = await db.one(`UPDATE users SET role=COALESCE($2::user_role, role), status=COALESCE($3::user_status, status)
    WHERE id=$1 AND deleted_at IS NULL RETURNING id, email, name, role, status`, [id, b.role || null, b.status || null]);
  if (!u) throw new HttpError(404, 'User tidak ditemukan');
  if (b.status === 'suspended') await db.query('UPDATE user_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [id]);
  await audit(req, 'admin.user_update', { targetType: 'user', targetId: id, details: b });
  res.json(u);
}));
module.exports = r;
