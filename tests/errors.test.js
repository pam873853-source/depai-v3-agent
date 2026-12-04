'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { errorHandler } = require('../server/middleware/errors');
const { HttpError } = require('../server/lib/http');

function run(err) {
  const out = {}; const res = { headersSent: false, status(s) { out.status = s; return this; }, json(j) { out.body = j; return this; } };
  const prev = process.env.NODE_ENV; process.env.NODE_ENV = 'production';
  const ce = console.error; console.error = () => {};
  try { errorHandler(err, { method: 'POST', originalUrl: '/api/agent/run' }, res, () => {}); } finally { process.env.NODE_ENV = prev; console.error = ce; }
  return out;
}

test('production: HttpError 503 (executor offline) keeps its explanatory message', () => {
  const r = run(new HttpError(503, 'Execution service tidak dapat dihubungi (ECONNREFUSED).'));
  assert.strictEqual(r.status, 503);
  assert.match(r.body.error, /Execution service tidak dapat dihubungi/);
});
test('production: missing table → migrate hint; unknown error → masked with error id', () => {
  const pg = Object.assign(new Error('relation "agent_tasks" does not exist'), { code: '42P01' });
  assert.match(run(pg).body.error, /db:migrate/);
  const r = run(new Error('secret internal detail'));
  assert.strictEqual(r.status, 500);
  assert.doesNotMatch(r.body.error, /secret/);
  assert.match(r.body.error, /kode [0-9a-f]{8}/);
  assert.match(r.body.errorId, /^[0-9a-f]{8}$/);
});
