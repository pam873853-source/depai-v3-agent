'use strict';
const db = require('../db/pool');
const { sha256, safeEqual } = require('../lib/crypto');
const { HttpError } = require('../lib/http');
const { config } = require('../config');

const COOKIE = 'depai_sid';
const cookieOpts = () => ({
  httpOnly: true, sameSite: 'lax', secure: config.isProd, path: '/',
  maxAge: config.sessionDays * 86400 * 1000,
});

/** Loads req.user from the HTTP-only session cookie (if valid). */
async function loadSession(req, _res, next) {
  try {
    const token = req.cookies?.[COOKIE];
    if (token) {
      const row = await db.one(
        `SELECT s.id AS session_id, s.csrf_token, s.expires_at, u.id, u.email, u.name, u.role, u.status, u.avatar_url
           FROM user_sessions s JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now()
            AND u.deleted_at IS NULL AND u.status = 'active'`, [sha256(token)]);
      if (row) {
        req.user = { id: row.id, email: row.email, name: row.name, role: row.role, avatarUrl: row.avatar_url };
        req.session = { id: row.session_id, csrf: row.csrf_token };
        // touch at most once per 5 minutes
        db.query(`UPDATE user_sessions SET last_seen_at = now() WHERE id = $1 AND last_seen_at < now() - interval '5 minutes'`, [row.session_id]).catch(() => {});
      }
    }
    next();
  } catch (e) { next(e); }
}

function requireAuth(req, _res, next) {
  if (!req.user) return next(new HttpError(401, 'Silakan login terlebih dahulu'));
  next();
}
function requireRole(role) {
  return (req, _res, next) => (req.user?.role === role ? next() : next(new HttpError(403, 'Akses ditolak')));
}
/** CSRF: double-check header token against the session-bound token for state-changing requests. */
function csrf(req, _res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (!req.session) return next(); // unauthenticated endpoints (login/register) rely on SameSite + origin check
  const t = req.get('x-csrf-token') || '';
  if (!safeEqual(t, req.session.csrf)) return next(new HttpError(403, 'CSRF token tidak valid'));
  next();
}
/** Origin check for all state-changing requests. */
function originCheck(req, _res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (!origin) return next(); // non-browser clients (curl/tests) — still need cookie + CSRF
  const host = req.get('x-forwarded-host') || req.get('host');
  try {
    if (new URL(origin).host !== host) return next(new HttpError(403, 'Origin tidak diizinkan'));
  } catch { return next(new HttpError(403, 'Origin tidak valid')); }
  next();
}

module.exports = { loadSession, requireAuth, requireRole, csrf, originCheck, COOKIE, cookieOpts };
