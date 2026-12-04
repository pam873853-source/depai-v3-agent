'use strict';
class HttpError extends Error {
  constructor(status, message, details) { super(message); this.status = status; this.details = details; }
}
const ah = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

/** Tiny schema validator: rules = { field: {type, required, min, max, pattern, enum} } */
function validate(body, rules) {
  const out = {}; const errors = {};
  for (const [k, r] of Object.entries(rules)) {
    let v = body ? body[k] : undefined;
    if (v === undefined || v === null || v === '') {
      if (r.required) errors[k] = 'wajib diisi';
      else if (r.default !== undefined) out[k] = r.default;
      continue;
    }
    if (r.type === 'string') {
      if (typeof v !== 'string') { errors[k] = 'harus berupa teks'; continue; }
      v = r.trim === false ? v : v.trim();
      if (r.min && v.length < r.min) errors[k] = `minimal ${r.min} karakter`;
      if (r.max && v.length > r.max) errors[k] = `maksimal ${r.max} karakter`;
      if (r.pattern && !r.pattern.test(v)) errors[k] = r.message || 'format tidak valid';
      if (r.enum && !r.enum.includes(v)) errors[k] = 'nilai tidak diizinkan';
    } else if (r.type === 'number') {
      v = Number(v);
      if (!Number.isFinite(v)) { errors[k] = 'harus berupa angka'; continue; }
      if (r.min !== undefined && v < r.min) errors[k] = `minimal ${r.min}`;
      if (r.max !== undefined && v > r.max) errors[k] = `maksimal ${r.max}`;
    } else if (r.type === 'boolean') {
      v = v === true || v === 'true';
    } else if (r.type === 'object') {
      if (typeof v !== 'object' || Array.isArray(v)) { errors[k] = 'harus berupa objek'; continue; }
    } else if (r.type === 'array') {
      if (!Array.isArray(v)) { errors[k] = 'harus berupa array'; continue; }
      if (r.max && v.length > r.max) errors[k] = `maksimal ${r.max} item`;
    }
    out[k] = v;
  }
  if (Object.keys(errors).length) throw new HttpError(422, 'Validasi gagal', errors);
  return out;
}
const isUuid = (s) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(s));
function assertUuid(s, name = 'id') { if (!isUuid(s)) throw new HttpError(400, `${name} tidak valid`); return s; }

module.exports = { HttpError, ah, validate, isUuid, assertUuid };
