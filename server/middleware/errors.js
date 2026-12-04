'use strict';
const crypto = require('crypto');
const { HttpError } = require('../lib/http');

function notFound(req, res) { res.status(404).json({ error: 'Endpoint tidak ditemukan' }); }

/** Known infrastructure failures → actionable message (no secrets, no stack). */
function describeUnexpected(err) {
  const code = err && err.code;
  if (code === '42P01' || code === '42703' || code === '42704') return 'Struktur database belum lengkap. Jalankan `npm run db:migrate` (schema.sql) ke database production, lalu coba lagi.';
  if (code === '28P01' || code === '3D000') return 'Database menolak koneksi (DATABASE_URL salah atau database tidak ada).';
  if (['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', 'EAI_AGAIN', '57P01', '53300'].includes(code)) return 'Database tidak dapat dihubungi. Periksa DATABASE_URL / status Neon.';
  if (/ENCRYPTION_KEY|Invalid key length/i.test(err && err.message)) return 'ENCRYPTION_KEY server tidak valid (harus 64 karakter hex).';
  return null;
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, _next) {
  const status = err.status || (err.type === 'entity.too.large' ? 413 : 500);
  const errorId = crypto.randomBytes(4).toString('hex');
  if (status >= 500) console.error(`[error ${errorId}]`, req.method, req.originalUrl, err);
  if (res.headersSent) return res.end();
  // HttpError messages are written by us for the user (e.g. "Execution service belum dikonfigurasi") → always show.
  // Unexpected errors are hidden in production, except well-known infrastructure causes.
  let message = err.message;
  if (!(err instanceof HttpError) && status >= 500 && process.env.NODE_ENV === 'production') {
    message = describeUnexpected(err) || `Terjadi kesalahan server (kode ${errorId}). Detail ada di log server.`;
  }
  res.status(status).json({ error: message, errorId: status >= 500 ? errorId : undefined, details: err.details });
}
module.exports = { notFound, errorHandler, describeUnexpected };
