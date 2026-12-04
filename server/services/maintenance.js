'use strict';
/** Maintenance mode: stored in system_settings('maintenance'), cached briefly, enforced for every non-admin API call. */
const { EventEmitter } = require('events');
const db = require('../db/pool');
const bus = new EventEmitter(); bus.setMaxListeners(0);

const KEY = 'maintenance';
const DEFAULT = { enabled: false, message: '', updatedAt: null, updatedBy: null };
let cache = null; let cachedAt = 0;
const TTL = 2000;

async function get(force = false) {
  if (!force && cache && Date.now() - cachedAt < TTL) return cache;
  const row = await db.one('SELECT value FROM system_settings WHERE key=$1', [KEY]);
  cache = { ...DEFAULT, ...(row?.value || {}) }; cachedAt = Date.now();
  return cache;
}
async function set({ enabled, message }, user) {
  const value = { enabled: !!enabled, message: String(message || '').slice(0, 500), updatedAt: new Date().toISOString(), updatedBy: user?.name || null };
  await db.query(`INSERT INTO system_settings (key, value, description) VALUES ($1,$2,'Mode maintenance (Admin)')
    ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value`, [KEY, value]);
  cache = value; cachedAt = Date.now();
  bus.emit('change', value); // instant push to streams on this instance; other instances pick it up by polling
  return value;
}
// Paths that stay reachable during maintenance (login so admins can get in, status/stream so clients see the state).
const OPEN = [/^\/api\/auth\//, /^\/api\/system\//, /^\/api\/admin(\/|$)/];
async function gate(req, res, next) {
  try {
    if (!req.path.startsWith('/api/') || OPEN.some((re) => re.test(req.path)) || req.user?.role === 'admin') return next();
    const m = await get();
    if (!m.enabled) return next();
    res.status(503).json({ error: m.message || 'DEPAI sedang maintenance. Coba lagi sebentar lagi.', maintenance: true });
  } catch (e) { next(e); }
}
const publicState = (m) => ({ enabled: m.enabled, message: m.message, updatedAt: m.updatedAt });
module.exports = { get, set, gate, bus, publicState };
