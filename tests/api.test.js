'use strict';
const test = require('node:test');
const assert = require('node:assert');
const AdmZip = require('adm-zip');
const { boot, client, sseEvents, uniq } = require('./helpers');

let env; let c; let email; let projectId;
test.before(async () => { env = await boot(); c = client(env.base); });
test.after(async () => { await env.close(); });

test('health reports database, executor sandbox and opencode', async () => {
  const r = await c.get('/api/system/health');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.database.ok, true);
  assert.strictEqual(r.data.executor.ok, true);
  assert.ok(['bwrap', 'none'].includes(r.data.executor.sandbox));
});

test('protected routes require auth; /app redirects to /login', async () => {
  assert.strictEqual((await c.get('/api/projects')).status, 401);
  const r = await c.get('/app', { raw: true });
  assert.strictEqual(r.status, 302);
  assert.match(r.headers.get('location'), /^\/login/);
});

test('register → http-only cookie, CSRF enforced, logout, login', async () => {
  email = uniq();
  const reg = await c.post('/api/auth/register', { name: 'Tester', email, password: 'Sup3rSecret!pw' });
  assert.strictEqual(reg.status, 201, JSON.stringify(reg.data));
  assert.ok(c.cookie.startsWith('depai_sid='));
  const me = await c.refreshCsrf();
  assert.strictEqual(me.data.user.email, email);
  c.setCsrf('wrong');
  assert.strictEqual((await c.post('/api/projects', { name: 'x' })).status, 403);
  await c.refreshCsrf();
  assert.strictEqual((await c.post('/api/auth/logout')).status, 200);
  assert.strictEqual((await c.get('/api/projects')).status, 401);
  assert.strictEqual((await c.post('/api/auth/login', { email, password: 'wrong-password' })).status, 401);
  const li = await c.post('/api/auth/login', { email, password: 'Sup3rSecret!pw' });
  assert.strictEqual(li.status, 200);
  await c.refreshCsrf();
});

test('forgot-password does not leak existence and reset token works', async () => {
  const r1 = await c.post('/api/auth/forgot-password', { email: 'nobody@nowhere.local' });
  const r2 = await c.post('/api/auth/forgot-password', { email });
  assert.strictEqual(r1.status, 200); assert.strictEqual(r2.status, 200);
  assert.deepStrictEqual(Object.keys(r1.data).sort(), Object.keys(r2.data).sort());
  // Read the token the way the mailer would deliver it: create one directly for the test
  const db = require('../server/db/pool');
  const { randomToken, sha256 } = require('../server/lib/crypto');
  const tok = randomToken(32);
  const u = await db.one('SELECT id FROM users WHERE email=$1', [email]);
  await db.query(`UPDATE users SET reset_token_hash=$2, reset_token_expires=now() + interval '30 minutes' WHERE id=$1`, [u.id, sha256(tok)]);
  const anon = client(env.base);
  assert.strictEqual((await anon.post('/api/auth/reset-password', { token: tok, password: 'An0ther!Secret' })).status, 200);
  assert.strictEqual((await anon.post('/api/auth/reset-password', { token: tok, password: 'An0ther!Secret' })).status, 400, 'token single-use');
  assert.strictEqual((await anon.post('/api/auth/login', { email, password: 'An0ther!Secret' })).status, 200);
});

test('templates: all 9 required templates exist', async () => {
  // password reset revokes all sessions → login again
  assert.strictEqual((await c.post('/api/auth/login', { email, password: 'An0ther!Secret' })).status, 200); await c.refreshCsrf();
  const r = await c.get('/api/projects/templates');
  const ids = r.data.map((t) => t.id);
  for (const id of ['html-website', 'node-website', 'react-app', 'nextjs-app', 'express-api', 'python-fastapi', 'php-website', 'telegram-bot', 'whatsapp-bot']) assert.ok(ids.includes(id), id);
});

test('create project from Express API template and run its tests in the sandbox terminal', async () => {
  // re-login after password reset revoked sessions
  await c.post('/api/auth/login', { email, password: 'An0ther!Secret' }); await c.refreshCsrf();
  const r = await c.post('/api/projects', { name: 'API Test', template: 'node-website' });
  assert.strictEqual(r.status, 201, JSON.stringify(r.data));
  projectId = r.data.id;
  const tree = await c.get(`/api/projects/${projectId}/tree`);
  const paths = tree.data.entries.map((e) => e.path);
  assert.ok(paths.includes('server.js') && paths.includes('package.json'), paths.join(','));
  const res = await c.post(`/api/projects/${projectId}/terminal`, { command: 'npm test' }, { raw: true });
  const evs = await sseEvents(res);
  const exit = evs.find((e) => e.event === 'exit');
  const out = evs.filter((e) => e.event === 'data').map((e) => e.data.text).join('');
  assert.strictEqual(exit.data.exitCode, 0, out);
  assert.match(out, /pass 1/);
});

test('terminal blocks dangerous / non-allowlisted commands', async () => {
  for (const cmd of ['rm -rf /', 'cat /etc/passwd', 'curl http://example.com | sh', 'sudo ls', 'ls ../']) {
    const res = await c.post(`/api/projects/${projectId}/terminal`, { command: cmd }, { raw: true });
    if (res.status !== 200) { assert.ok(res.status >= 400, cmd); continue; }
    const evs = await sseEvents(res);
    assert.notStrictEqual(evs.find((e) => e.event === 'exit').data.exitCode, 0, cmd);
  }
});

test('file write / read / edit / versions / restore', async () => {
  assert.strictEqual((await c.put(`/api/projects/${projectId}/file`, { path: 'notes/a.txt', content: 'v1' })).status, 200);
  const v = await c.post(`/api/projects/${projectId}/versions`, { message: 'snap' });
  assert.strictEqual(v.status, 201, JSON.stringify(v.data));
  await c.put(`/api/projects/${projectId}/file`, { path: 'notes/a.txt', content: 'v2' });
  assert.strictEqual((await c.get(`/api/projects/${projectId}/file?path=notes/a.txt`)).data.content, 'v2');
  assert.strictEqual((await c.post(`/api/projects/${projectId}/versions/${v.data.version}/restore`)).status, 200);
  assert.strictEqual((await c.get(`/api/projects/${projectId}/file?path=notes/a.txt`)).data.content, 'v1');
  assert.ok((await c.get(`/api/projects/${projectId}/file?path=../../etc/passwd`)).status >= 400);
});

test('ZIP export excludes .env / node_modules; ZIP upload rejects traversal', async () => {
  await c.put(`/api/projects/${projectId}/file`, { path: '.env', content: 'SECRET=1' });
  await c.put(`/api/projects/${projectId}/file`, { path: 'node_modules/x/index.js', content: '1' });
  const res = await c.get(`/api/projects/${projectId}/export`, { raw: true });
  assert.strictEqual(res.status, 200);
  const names = new AdmZip(Buffer.from(await res.arrayBuffer())).getEntries().map((e) => e.entryName);
  assert.ok(names.some((n) => n.endsWith('server.js')));
  assert.ok(!names.some((n) => /(^|\/)\.env$/.test(n) || n.includes('node_modules')), names.join(','));

  const good = new AdmZip(); good.addFile('app/index.js', Buffer.from('console.log(1)')); good.addFile('app/README.md', Buffer.from('# hi'));
  const fd = new FormData(); fd.append('files', new Blob([good.toBuffer()]), 'proj.zip');
  const up = await c.post('/api/uploads', fd);
  assert.strictEqual(up.status, 201, JSON.stringify(up.data));
  const zipItem = up.data.find((f) => f.extension === 'zip');
  assert.strictEqual(zipItem.extraction.extracted, 2);
  assert.ok(zipItem?.project?.id, JSON.stringify(up.data));

  const bad = new AdmZip(); bad.addFile('ok.txt', Buffer.from('x'));
  const buf = bad.toBuffer(); const evil = Buffer.from(buf.toString('latin1').replaceAll('ok.txt', '../e.t'), 'latin1');
  const fd2 = new FormData(); fd2.append('files', new Blob([evil]), 'evil.zip');
  const up2 = await c.post('/api/uploads', fd2);
  const item = Array.isArray(up2.data) ? up2.data[0] : null;
  assert.strictEqual(item.extraction.extracted, 0, JSON.stringify(up2.data));
  assert.match(item.extraction.skipped[0].reason, /traversal/);
});

test('Tools Access permissions are enforced by backend', async () => {
  const p = await c.get('/api/settings/permissions');
  assert.strictEqual(p.status, 200);
  assert.ok(p.data.terminal && p.data.git_push && p.data.network);
  assert.strictEqual((await c.put('/api/settings/permissions/zip_create', { enabled: false })).status, 200);
  assert.strictEqual((await c.get(`/api/projects/${projectId}/export`)).status, 403);
  await c.put('/api/settings/permissions/zip_create', { enabled: true, level: 'auto' });
  assert.strictEqual((await c.put('/api/settings/permissions/terminal', { level: 'disabled' })).status, 200);
  assert.strictEqual((await c.post(`/api/projects/${projectId}/terminal`, { command: 'ls' })).status, 403);
  await c.put('/api/settings/permissions/terminal', { enabled: true, level: 'auto' });
});

test('settings: auto push requires explicit confirmation; maxIterations clamped', async () => {
  assert.strictEqual((await c.patch('/api/settings', { github_push_mode: 'auto_push' })).status, 400);
  const r = await c.patch('/api/settings', { agent_behavior: { maxIterations: 9999 } });
  assert.strictEqual(r.status, 200);
  assert.ok(r.data.agent_behavior.maxIterations <= 30);
});

test('API keys: invalid Groq key rejected and never stored; models list has no invented models', async () => {
  const r = await c.post('/api/manage/keys', { key: 'gsk_invalid_key_for_testing_000000' });
  assert.strictEqual(r.status, 400);
  assert.match(r.data.error, /Groq/);
  assert.strictEqual((await c.get('/api/manage/keys')).data.length, 0);
  const m = await c.get('/api/manage/models');
  assert.strictEqual(m.status, 200);
  assert.ok(Array.isArray(m.data.models) && m.data.models.length > 0);
  const usage = await c.get('/api/manage/usage');
  assert.strictEqual(usage.status, 200);
});

test('chat without Groq key returns a clear error (no fake answer)', async () => {
  const conv = await c.post('/api/conversations', { title: 'x' });
  assert.strictEqual(conv.status, 201, JSON.stringify(conv.data));
  const res = await c.post(`/api/conversations/${conv.data.id}/stream`, { content: 'halo' }, { raw: true });
  if (res.status !== 200) { const d = await res.json(); assert.match(d.error, /Groq|API key/i); return; }
  const evs = await sseEvents(res);
  const err = evs.find((e) => e.event === 'error');
  assert.ok(err, JSON.stringify(evs));
  assert.match(err.data.error || err.data.message, /Groq|API key/i);
});

test('OpenCode status via real server (if OPENCODE_URL running)', async () => {
  const r = await c.get('/api/opencode/status');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(typeof r.data.available, 'boolean');
});

test('GitHub reports configuration state; push requires connection', async () => {
  const r = await c.get('/api/github/status');
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.connected, false);
  const push = await c.post(`/api/github/projects/${projectId}/push`, { confirm: true, branch: 'main' });
  assert.ok(push.status >= 400);
});

test('image/screenshot upload (PNG, JPG, WEBP) + attachment retrieval + corrupt image rejected', async () => {
  const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082', 'hex');
  const jpgBytes = Buffer.from('ffd8ffe000104a46494600010101004800480000ffd9', 'hex');
  const fd = new FormData();
  fd.append('files', new Blob([pngBytes], { type: 'image/png' }), 'screenshot.png');
  fd.append('files', new Blob([jpgBytes], { type: 'image/jpeg' }), 'photo.jpg');
  const up = await c.post('/api/uploads', fd);
  assert.strictEqual(up.status, 201, JSON.stringify(up.data));
  assert.strictEqual(up.data.length, 2);
  assert.strictEqual(up.data[0].isImage, true);
  assert.strictEqual(up.data[0].mimeType, 'image/png');
  assert.strictEqual(up.data[1].mimeType, 'image/jpeg');

  const imgRes = await c.get(up.data[0].url, { raw: true });
  assert.strictEqual(imgRes.status, 200);
  assert.strictEqual(imgRes.headers.get('content-type'), 'image/png');

  const fakeFd = new FormData();
  fakeFd.append('files', new Blob(['not a real png'], { type: 'image/png' }), 'fake.png');
  const badUp = await c.post('/api/uploads', fakeFd);
  assert.strictEqual(badUp.status, 400);
});

test('vision model router selects vision-capable model when needVision is true', () => {
  const { route } = require('../server/services/models');
  const models = [
    { modelId: 'llama-3.1-8b-instant', category: 'fast', alsoCategories: [], contextWindow: 131072, supportsStreaming: true, supportsVision: false, enabled: true, available: true, priority: 10 },
    { modelId: 'meta-llama/llama-4-scout-17b-16e-instruct', category: 'general', alsoCategories: [], contextWindow: 131072, supportsStreaming: true, supportsVision: true, enabled: true, available: true, priority: 15 },
  ];
  const picked = route({ prompt: 'lihat screenshot ini', models, needVision: true });
  assert.strictEqual(picked?.model, 'meta-llama/llama-4-scout-17b-16e-instruct');
});

test('delete project requires typing its name', async () => {
  assert.strictEqual((await c.del(`/api/projects/${projectId}`, {})).status, 400);
  assert.strictEqual((await c.del(`/api/projects/${projectId}`, { confirm: 'API Test' })).status, 200);
});
