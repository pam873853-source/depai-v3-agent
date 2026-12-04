'use strict';
const db = require('../db/pool');
async function audit(req, action, { targetType, targetId, details } = {}) {
  try {
    await db.query(
      `INSERT INTO audit_logs (user_id, action, target_type, target_id, ip_address, user_agent, details)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [req?.user?.id || null, action, targetType || null, targetId ? String(targetId) : null,
       ipOf(req), req?.headers?.['user-agent']?.slice(0, 300) || null, details || {}]);
  } catch (e) { console.error('[audit]', e.message); }
}
function ipOf(req) {
  const raw = (req?.headers?.['x-forwarded-for'] || '').split(',')[0].trim() || req?.socket?.remoteAddress || null;
  if (!raw) return null;
  return raw.replace(/^::ffff:/, '');
}
async function notify(userId, title, body, { type = 'info', link } = {}) {
  try { await db.query('INSERT INTO notifications (user_id,type,title,body,link) VALUES ($1,$2,$3,$4,$5)', [userId, type, title, body || null, link || null]); }
  catch (e) { console.error('[notify]', e.message); }
}
module.exports = { audit, ipOf, notify };
