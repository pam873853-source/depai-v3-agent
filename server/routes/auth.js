'use strict';
const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db/pool');
const { ah, validate, HttpError } = require('../lib/http');
const { sha256, randomToken } = require('../lib/crypto');
const { audit, ipOf } = require('../lib/audit');
const { requireAuth, COOKIE, cookieOpts } = require('../middleware/auth');
const { rateLimit } = require('../middleware/rateLimit');
const { sendMail } = require('../services/mailer');
const { config } = require('../config');

const r = express.Router();
const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, key: (req) => req.ip, name: 'auth' });
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
const PASSWORD = { type: 'string', required: true, min: 8, max: 200, trim: false, pattern: /^(?=.*[A-Za-z])(?=.*\d).+$/, message: 'minimal 8 karakter, kombinasi huruf dan angka' };
const BCRYPT_ROUNDS = 12;
let DUMMY; const dummyHash = () => (DUMMY ||= bcrypt.hashSync('depai-timing-equalizer', BCRYPT_ROUNDS)); // constant-time-ish login for unknown emails

async function createSession(req, res, user) {
  const token = randomToken(32); const csrf = randomToken(24);
  await db.query(`INSERT INTO user_sessions (user_id, token_hash, csrf_token, ip_address, user_agent, expires_at)
    VALUES ($1,$2,$3,$4,$5, now() + ($6 || ' days')::interval)`, [user.id, sha256(token), csrf, ipOf(req), (req.get('user-agent') || '').slice(0, 300), String(config.sessionDays)]);
  res.cookie(COOKIE, token, cookieOpts());
  return csrf;
}
const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role, avatarUrl: u.avatar_url ?? u.avatarUrl ?? null });

r.post('/register', authLimiter, ah(async (req, res) => {
  const b = validate(req.body, { name: { type: 'string', required: true, min: 2, max: 120 }, email: { type: 'string', required: true, max: 254, pattern: EMAIL, message: 'email tidak valid' }, password: PASSWORD });
  const exists = await db.one('SELECT 1 FROM users WHERE email=$1 AND deleted_at IS NULL', [b.email.toLowerCase()]);
  if (exists) throw new HttpError(409, 'Email sudah terdaftar');
  const hash = await bcrypt.hash(b.password, BCRYPT_ROUNDS);
  const user = await db.tx(async (t) => {
    const { c } = await t.one('SELECT count(*)::int AS c FROM users');
    const u = await t.one(`INSERT INTO users (email, name, password_hash, role) VALUES ($1,$2,$3,$4) RETURNING *`, [b.email.toLowerCase(), b.name, hash, c === 0 ? 'admin' : 'user']);
    const plan = await t.one(`SELECT id FROM pricing_plans WHERE slug='free'`);
    if (plan) await t.query(`INSERT INTO subscriptions (user_id, plan_id, status) VALUES ($1,$2,'active')`, [u.id, plan.id]);
    await t.query(`INSERT INTO notifications (user_id, type, title, body) VALUES ($1,'success','Selamat datang di DEPAI V3.0','Atur Groq API key di API Management untuk mulai.')`, [u.id]);
    return u;
  });
  req.user = user;
  const csrf = await createSession(req, res, user);
  await audit(req, 'auth.register', { targetType: 'user', targetId: user.id });
  res.status(201).json({ user: publicUser(user), csrfToken: csrf });
}));

r.post('/login', authLimiter, ah(async (req, res) => {
  const b = validate(req.body, { email: { type: 'string', required: true, max: 254 }, password: { type: 'string', required: true, max: 200, trim: false } });
  const user = await db.one('SELECT * FROM users WHERE email=$1 AND deleted_at IS NULL', [b.email.toLowerCase()]);
  const fail = async () => { await audit(req, 'auth.login_failed', { details: { email: b.email.toLowerCase() } }); throw new HttpError(401, 'Email atau password salah'); };
  if (!user) { await bcrypt.compare(b.password, dummyHash()); return fail(); }
  if (user.locked_until && new Date(user.locked_until) > new Date()) throw new HttpError(423, 'Akun dikunci sementara karena terlalu banyak percobaan login. Coba lagi dalam 15 menit.');
  if (user.status !== 'active') throw new HttpError(403, 'Akun tidak aktif');
  if (!(await bcrypt.compare(b.password, user.password_hash))) {
    await db.query(`UPDATE users SET failed_logins = failed_logins + 1, locked_until = CASE WHEN failed_logins + 1 >= 5 THEN now() + interval '15 minutes' ELSE locked_until END WHERE id=$1`, [user.id]);
    return fail();
  }
  await db.query('UPDATE users SET failed_logins=0, locked_until=NULL, last_login_at=now() WHERE id=$1', [user.id]);
  req.user = user;
  const csrf = await createSession(req, res, user);
  await audit(req, 'auth.login', { targetType: 'user', targetId: user.id });
  res.json({ user: publicUser(user), csrfToken: csrf });
}));

r.post('/logout', ah(async (req, res) => {
  if (req.session) { await db.query('UPDATE user_sessions SET revoked_at=now() WHERE id=$1', [req.session.id]); await audit(req, 'auth.logout'); }
  res.clearCookie(COOKIE, { ...cookieOpts(), maxAge: undefined });
  res.json({ ok: true });
}));

r.get('/me', ah(async (req, res) => {
  if (!req.user) return res.status(401).json({ error: 'Belum login' });
  res.json({ user: req.user, csrfToken: req.session.csrf });
}));

r.post('/forgot-password', authLimiter, ah(async (req, res) => {
  const b = validate(req.body, { email: { type: 'string', required: true, max: 254 } });
  const user = await db.one('SELECT id, email, name FROM users WHERE email=$1 AND deleted_at IS NULL', [b.email.toLowerCase()]);
  if (user) {
    const token = randomToken(32);
    await db.query(`UPDATE users SET reset_token_hash=$2, reset_token_expires=now() + interval '1 hour' WHERE id=$1`, [user.id, sha256(token)]);
    const link = `${config.appUrl}/reset-password?token=${token}`;
    // Delivery errors are logged, not returned, so the response stays identical (no account enumeration).
    await sendMail({ to: user.email, subject: 'Reset password DEPAI', text: `Halo ${user.name},\n\nBuka tautan berikut untuk mereset password (berlaku 1 jam):\n${link}\n\nAbaikan email ini jika kamu tidak memintanya.` }).catch((e) => console.error('[mail] gagal mengirim reset password:', e.message));
    await audit(req, 'auth.forgot_password', { targetType: 'user', targetId: user.id });
  }
  // Same response whether or not the email exists (no account enumeration)
  res.json({ ok: true, message: 'Jika email terdaftar, tautan reset telah dikirim.' });
}));

r.post('/reset-password', authLimiter, ah(async (req, res) => {
  const b = validate(req.body, { token: { type: 'string', required: true, max: 200 }, password: PASSWORD });
  const user = await db.one('SELECT id FROM users WHERE reset_token_hash=$1 AND reset_token_expires > now() AND deleted_at IS NULL', [sha256(b.token)]);
  if (!user) throw new HttpError(400, 'Token reset tidak valid atau kedaluwarsa');
  const hash = await bcrypt.hash(b.password, BCRYPT_ROUNDS);
  await db.tx(async (t) => {
    await t.query('UPDATE users SET password_hash=$2, reset_token_hash=NULL, reset_token_expires=NULL, failed_logins=0, locked_until=NULL WHERE id=$1', [user.id, hash]);
    await t.query('UPDATE user_sessions SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL', [user.id]);
  });
  await audit({ ...req, user }, 'auth.reset_password', { targetType: 'user', targetId: user.id });
  res.json({ ok: true });
}));

// ---- authenticated account endpoints ----
r.patch('/profile', requireAuth, ah(async (req, res) => {
  const b = validate(req.body, { name: { type: 'string', min: 2, max: 120 }, avatarUrl: { type: 'string', max: 500, pattern: /^https:\/\//, message: 'harus URL https' } });
  const u = await db.one('UPDATE users SET name=COALESCE($2,name), avatar_url=COALESCE($3,avatar_url) WHERE id=$1 RETURNING *', [req.user.id, b.name || null, b.avatarUrl || null]);
  await audit(req, 'account.profile_update');
  res.json({ user: publicUser(u) });
}));
r.post('/change-password', requireAuth, ah(async (req, res) => {
  const b = validate(req.body, { currentPassword: { type: 'string', required: true, trim: false }, newPassword: PASSWORD });
  const u = await db.one('SELECT password_hash FROM users WHERE id=$1', [req.user.id]);
  if (!(await bcrypt.compare(b.currentPassword, u.password_hash))) throw new HttpError(400, 'Password saat ini salah');
  await db.query('UPDATE users SET password_hash=$2 WHERE id=$1', [req.user.id, await bcrypt.hash(b.newPassword, BCRYPT_ROUNDS)]);
  await db.query('UPDATE user_sessions SET revoked_at=now() WHERE user_id=$1 AND id<>$2 AND revoked_at IS NULL', [req.user.id, req.session.id]);
  await audit(req, 'account.password_change');
  res.json({ ok: true });
}));
r.get('/sessions', requireAuth, ah(async (req, res) => {
  const rows = await db.many(`SELECT id, ip_address, user_agent, created_at, last_seen_at, expires_at FROM user_sessions WHERE user_id=$1 AND revoked_at IS NULL AND expires_at > now() ORDER BY last_seen_at DESC`, [req.user.id]);
  res.json(rows.map((s) => ({ ...s, current: s.id === req.session.id })));
}));
r.delete('/sessions/:id', requireAuth, ah(async (req, res) => {
  await db.query('UPDATE user_sessions SET revoked_at=now() WHERE id=$1 AND user_id=$2', [req.params.id, req.user.id]);
  await audit(req, 'account.session_revoke', { targetType: 'session', targetId: req.params.id });
  res.json({ ok: true });
}));
r.delete('/account', requireAuth, ah(async (req, res) => {
  const b = validate(req.body, { password: { type: 'string', required: true, trim: false } });
  const u = await db.one('SELECT password_hash FROM users WHERE id=$1', [req.user.id]);
  if (!(await bcrypt.compare(b.password, u.password_hash))) throw new HttpError(400, 'Password salah');
  await db.query(`UPDATE users SET deleted_at=now(), status='deleted' WHERE id=$1`, [req.user.id]);
  await db.query('UPDATE user_sessions SET revoked_at=now() WHERE user_id=$1', [req.user.id]);
  await audit(req, 'account.delete');
  res.clearCookie(COOKIE, { ...cookieOpts(), maxAge: undefined });
  res.json({ ok: true });
}));

module.exports = r;
