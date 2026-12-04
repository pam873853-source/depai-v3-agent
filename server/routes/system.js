'use strict';
const express = require('express');
const db = require('../db/pool');
const { ah } = require('../lib/http');
const { executor, getBaseUrl } = require('../services/executorClient');
const opencode = require('../services/opencode');
const mailer = require('../services/mailer');
const { config } = require('../config');

const maintenance = require('../services/maintenance');
const { openSse } = require('../lib/sse');

const pub = express.Router();
pub.get('/maintenance', ah(async (_req, res) => res.json(maintenance.publicState(await maintenance.get()))));
/** Real-time maintenance state (SSE). Pushes instantly on this instance and polls the DB every 3 s for other instances. */
pub.get('/maintenance/stream', ah(async (req, res) => {
  const sse = openSse(res);
  let last = '';
  const push = (m) => { const p = maintenance.publicState(m); const k = JSON.stringify(p); if (k !== last) { last = k; sse.send('maintenance', p); } };
  push(await maintenance.get(true));
  const onChange = (m) => push(m);
  maintenance.bus.on('change', onChange);
  const poll = setInterval(() => maintenance.get(true).then(push).catch(() => {}), 3000);
  // Serverless hosts cap request time; end politely so EventSource reconnects.
  const stop = setTimeout(() => sse.end(), 240000);
  res.on('close', () => { clearInterval(poll); clearTimeout(stop); maintenance.bus.off('change', onChange); sse.end(); });
}));
pub.get('/health', ah(async (_req, res) => {
  const out = { ok: true, version: '3.0.0', time: new Date().toISOString() };
  try { out.database = await db.health(); } catch (e) { out.ok = false; out.database = { ok: false, error: e.message }; }
  try { out.executor = await executor.health(); } catch (e) { out.executor = { ok: false, error: e.message }; }
  out.opencode = await opencode.health();
  res.status(out.ok ? 200 : 503).json({ ...out, database: out.database && { ok: out.database.ok, latencyMs: out.database.latencyMs, error: out.database.error } });
}));
pub.get('/pricing', ah(async (_req, res) => res.json(await db.many('SELECT slug, name, price_cents, currency, interval, limits, features FROM pricing_plans WHERE is_active ORDER BY sort_order'))));

const priv = express.Router();
priv.get('/status', ah(async (req, res) => {
  let dbh; try { dbh = await db.health(); } catch (e) { dbh = { ok: false, error: e.message }; }
  let ex; try { ex = { ...(await executor.health()), url: config.executor.url ? 'remote' : 'embedded' }; } catch (e) { ex = { ok: false, error: e.message }; }
  const stats = await db.one(`SELECT (SELECT count(*) FROM users)::int AS users, pg_size_pretty(pg_database_size(current_database())) AS db_size`);
  res.json({ database: { ...dbh, ...stats, isNeon: /neon\.tech/.test(config.databaseUrl) }, executor: ex, executorUrl: getBaseUrl() ? true : false,
    opencode: await opencode.health(), github: { configured: !!(config.github.clientId && config.github.clientSecret) }, mail: { configured: mailer.configured() }, groqSystemKey: !!config.groqKey });
}));
priv.get('/notifications', ah(async (req, res) => res.json(await db.many('SELECT id, type, title, body, link, read_at, created_at FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50', [req.user.id]))));
priv.post('/notifications/read-all', ah(async (req, res) => { await db.query('UPDATE notifications SET read_at=now() WHERE user_id=$1 AND read_at IS NULL', [req.user.id]); res.json({ ok: true }); }));
priv.get('/audit-logs', ah(async (req, res) => res.json(await db.many('SELECT id, action, target_type, target_id, ip_address, details, created_at FROM audit_logs WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100', [req.user.id]))));
priv.get('/subscription', ah(async (req, res) => res.json(await db.one(`SELECT s.status, s.current_period_start, p.slug, p.name, p.limits FROM subscriptions s JOIN pricing_plans p ON p.id=s.plan_id WHERE s.user_id=$1 AND s.status IN ('trialing','active','past_due')`, [req.user.id]))));

module.exports = { pub, priv };
