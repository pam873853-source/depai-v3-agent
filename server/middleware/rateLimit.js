'use strict';
const { HttpError } = require('../lib/http');
// Sliding-window in-memory limiter. On multi-instance/serverless this is per-instance;
// put a shared store (e.g. Upstash Redis) behind the same interface for global limits.
function rateLimit({ windowMs = 60000, max = 60, key = (req) => req.user?.id || req.ip, name = 'global' } = {}) {
  const hits = new Map();
  setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (v.reset < now) hits.delete(k); }, windowMs).unref();
  return (req, res, next) => {
    const k = name + ':' + key(req); const now = Date.now();
    let e = hits.get(k);
    if (!e || e.reset < now) { e = { count: 0, reset: now + windowMs }; hits.set(k, e); }
    e.count++;
    res.set('X-RateLimit-Limit', String(max));
    res.set('X-RateLimit-Remaining', String(Math.max(0, max - e.count)));
    if (e.count > max) { res.set('Retry-After', String(Math.ceil((e.reset - now) / 1000))); return next(new HttpError(429, 'Terlalu banyak permintaan, coba lagi nanti')); }
    next();
  };
}
module.exports = { rateLimit };
