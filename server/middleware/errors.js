'use strict';
function notFound(req, res) { res.status(404).json({ error: 'Endpoint tidak ditemukan' }); }
// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, _next) {
  const status = err.status || (err.type === 'entity.too.large' ? 413 : 500);
  if (status >= 500) console.error('[error]', req.method, req.originalUrl, err);
  if (res.headersSent) return res.end();
  res.status(status).json({ error: status >= 500 && process.env.NODE_ENV === 'production' ? 'Terjadi kesalahan server' : err.message, details: err.details });
}
module.exports = { notFound, errorHandler };
