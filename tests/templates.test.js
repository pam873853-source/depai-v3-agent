'use strict';
/** Every runnable template must pass its own bundled test suite inside the real sandbox. */
const test = require('node:test');
const assert = require('node:assert');
const { boot, client, sseEvents, uniq } = require('./helpers');

let env; let c;
test.before(async () => {
  env = await boot(); c = client(env.base);
  const r = await c.post('/api/auth/register', { name: 'Tpl Tester', email: uniq(), password: 'Rahasia123' });
  assert.strictEqual(r.status, 201); await c.refreshCsrf();
});
test.after(async () => { await env.close(); });

async function run(pid, command) {
  const res = await c.req('POST', `/api/projects/${pid}/terminal`, { command }, { raw: true });
  const evs = await sseEvents(res);
  const exit = evs.find((e) => e.event === 'exit').data;
  const out = evs.filter((e) => e.event === 'data').map((e) => e.data.text).join('');
  return { exit, out };
}
const CASES = [
  ['node-website', 'npm test'],
  ['telegram-bot', 'npm test'],
  ['express-api', 'npm install --no-audit --no-fund && npm test'],
  ['whatsapp-bot', 'npm install --no-audit --no-fund && npm test'],
];
for (const [tpl, cmd] of CASES) {
  test(`template ${tpl}: ${cmd}`, { timeout: 240000 }, async () => {
    const p = await c.post('/api/projects', { name: `T ${tpl}`, template: tpl });
    assert.strictEqual(p.status, 201);
    const { exit, out } = await run(p.data.id, cmd);
    assert.strictEqual(exit.exitCode, 0, out.slice(-2000));
    assert.match(out, /# pass [1-9]/);
    assert.match(out, /# fail 0/);
  });
}
