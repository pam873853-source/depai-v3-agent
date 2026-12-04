'use strict';
/** Real integration test against a running `opencode serve` (skipped when OPENCODE_URL is not reachable). */
require('dotenv').config({ quiet: true });
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const oc = require('../server/services/opencode');

test('OpenCode server: health, providers, session lifecycle and event stream', async (t) => {
  const h = await oc.health();
  if (!h.available) return t.skip('OpenCode server not running: ' + h.error);
  assert.match(h.version, /^\d+\.\d+/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'depai-oc-'));
  const prov = await oc.providers(dir);
  assert.ok(prov.providers.length > 0);
  const s = await oc.createSession(dir, { title: 'depai test', perms: { file_write: { enabled: true, level: 'auto' }, terminal: { enabled: true, level: 'ask' }, network: { enabled: false } } });
  assert.match(s.id, /^ses_/);
  const events = [];
  const streamP = oc.streamSession(dir, s.id, { onEvent: (e) => events.push(e.type), timeoutMs: 90000 });
  await new Promise((r) => setTimeout(r, 300));
  const pick = prov.providers.find((p) => p.id === 'opencode') || prov.providers[0];
  await oc.promptAsync(dir, s.id, { providerID: pick.id, modelID: pick.models[0].id, text: 'Reply with the word OK.' });
  await streamP.catch(() => {});
  assert.ok(events.includes('session.status') || events.some((e) => e.startsWith('message')), events.join(','));
  const msgs = await oc.messages(dir, s.id);
  assert.ok(msgs.some((m) => m.info.role === 'user'));
  await oc.abort(dir, s.id);
});
