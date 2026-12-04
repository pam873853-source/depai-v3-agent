'use strict';
/** Public URL helpers. The GitHub callback must point at the domain the user is actually on, not localhost. */
const { config } = require('../config');

const LOCAL = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);
function isLocal(u) { try { return LOCAL.has(new URL(u).hostname); } catch { return true; } }

/** Origin of the current request (behind Vercel/Render/Railway proxies: x-forwarded-*). */
function requestBase(req) {
  const proto = String(req.get('x-forwarded-proto') || req.protocol || 'http').split(',')[0].trim();
  const host = String(req.get('x-forwarded-host') || req.get('host') || '').split(',')[0].trim();
  return `${proto}://${host}`;
}

/**
 * GitHub OAuth redirect_uri. Uses GITHUB_CALLBACK_URL / APP_URL when they match a real deployment; if they still
 * point at localhost while the app is served from a real domain (common when .env.example was copied), the
 * current domain is used instead. GitHub itself rejects a redirect_uri that doesn't match the OAuth App setting,
 * so a forged Host header can't redirect the code anywhere else.
 */
function githubCallbackUrl(req) {
  const base = requestBase(req);
  const fromEnv = config.github.callbackUrl;
  if (fromEnv && !(isLocal(fromEnv) && !isLocal(base))) return fromEnv;
  const app = config.appUrl;
  const root = app && !(isLocal(app) && !isLocal(base)) ? app.replace(/\/$/, '') : base;
  return root + '/api/github/callback';
}

module.exports = { isLocal, requestBase, githubCallbackUrl };
