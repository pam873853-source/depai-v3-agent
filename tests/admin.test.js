'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { boot, client, uniq } = require('./helpers');
const { config } = require('../server/config');

const ADMIN = { username: 'Admin Test ' + Date.now(), password: 'AdminT3st!pw', email: uniq() };
let base, admin, user;
test.before(async () => {
  Object.assign(config.admin, ADMIN);
  ({ base } = await boot());
  admin = client(base); user = client(base);
  await user.post('/api/auth/register', { name: 'Biasa', email: uniq(), password: 'Sup3rSecret!pw' });
  await user.refreshCsrf();
});
test.after(async () => {
  // always leave maintenance off for other tests / the dev DB
  await admin.put('/api/admin/maintenance', { enabled: false, message: '' }).catch(() => {});
  const { close } = await boot(); await close();
});

test('admin logs in with username (case-insensitive); wrong password rejected', async () => {
  assert.strictEqual((await admin.post('/api/auth/login', { email: ADMIN.username, password: 'salah-banget' })).status, 401);
  const li = await admin.post('/api/auth/login', { email: ADMIN.username.toUpperCase(), password: ADMIN.password });
  assert.strictEqual(li.status, 200, JSON.stringify(li.data));
  const me = await admin.refreshCsrf();
  assert.strictEqual(me.data.user.role, 'admin');
});

test('non-admin cannot reach /api/admin', async () => {
  assert.strictEqual((await user.get('/api/admin/overview')).status, 403);
  assert.strictEqual((await user.put('/api/admin/maintenance', { enabled: true })).status, 403);
});

test('maintenance: gate blocks users with 503, admin bypasses, public status + SSE reflect it', async () => {
  const sseRes = fetch(base + '/api/system/maintenance/stream');
  const on = await admin.put('/api/admin/maintenance', { enabled: true, message: 'Update server' });
  assert.strictEqual(on.status, 200, JSON.stringify(on.data));
  assert.strictEqual(on.data.enabled, true);
  const blocked = await user.get('/api/conversations');
  assert.strictEqual(blocked.status, 503);
  assert.strictEqual(blocked.data.maintenance, true);
  assert.strictEqual((await user.get('/api/auth/me')).status, 200, 'auth stays reachable');
  assert.strictEqual((await admin.get('/api/conversations')).status, 200, 'admin bypass');
  const pub = await client(base).get('/api/system/maintenance');
  assert.strictEqual(pub.data.enabled, true);
  assert.strictEqual(pub.data.message, 'Update server');
  // SSE: read first chunk(s) then abort
  const res = await sseRes; const reader = res.body.getReader(); let txt = '';
  const t0 = Date.now();
  while (!/"enabled":true/.test(txt) && Date.now() - t0 < 5000) { const { value, done } = await reader.read(); if (done) break; txt += Buffer.from(value).toString(); }
  reader.cancel();
  assert.match(txt, /event: maintenance/);
  assert.match(txt, /"enabled":true/);
  const off = await admin.put('/api/admin/maintenance', { enabled: false, message: '' });
  assert.strictEqual(off.data.enabled, false);
  assert.strictEqual((await user.get('/api/conversations')).status, 200);
});

test('admin user management: suspend revokes session, cannot modify self', async () => {
  const meU = await user.get('/api/auth/me');
  const list = await admin.get('/api/admin/users?q=' + encodeURIComponent(meU.data.user.email));
  assert.strictEqual(list.status, 200);
  const target = list.data.find((x) => x.email === meU.data.user.email);
  assert.ok(target);
  const meA = await admin.get('/api/auth/me');
  assert.strictEqual((await admin.patch(`/api/admin/users/${meA.data.user.id}`, { status: 'suspended' })).status, 400);
  assert.strictEqual((await admin.patch(`/api/admin/users/${target.id}`, { status: 'suspended' })).status, 200);
  assert.strictEqual((await user.get('/api/conversations')).status, 401);
  assert.strictEqual((await admin.patch(`/api/admin/users/${target.id}`, { status: 'active' })).status, 200);
  const ov = await admin.get('/api/admin/overview');
  assert.ok(ov.data.stats.users >= 2);
});
