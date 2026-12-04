'use strict';
/**
 * End-to-end test of the agent loop (tools → sandbox executor → DB → SSE → PROJECT COMPLETED).
 * The LLM is replaced by a local test double that speaks the Groq/OpenAI wire format, because no
 * real Groq key is available in CI. Everything else (executor, sandbox, DB, approvals) is real.
 */
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { config } = require('../server/config');
const { boot, client, sseEvents, uniq } = require('./helpers');

const script = [
  // 1. inspect
  [{ name: 'list_files', args: {} }],
  // 2. write code + a test that FAILS (bug: subtraction)
  [{ name: 'write_file', args: { path: 'math.js', content: 'exports.add = (a, b) => a - b;\n' } },
    { name: 'write_file', args: { path: 'math.test.js', content: "const t=require('node:test');const a=require('node:assert');const {add}=require('./math');t('add',()=>a.strictEqual(add(2,3),5));\n" } },
    { name: 'write_file', args: { path: 'tmp.txt', content: 'temp' } }],
  // 3. run tests (fail)
  [{ name: 'run_command', args: { command: 'node --test' } }],
  // 4. fix the bug
  [{ name: 'edit_file', args: { path: 'math.js', old_string: 'a - b', new_string: 'a + b' } }],
  // 5. re-run (pass)
  [{ name: 'run_command', args: { command: 'node --test' } }],
  // 6. delete temp file (requires approval)
  [{ name: 'delete_file', args: { path: 'tmp.txt' } }],
  // 7. finish
  [{ name: 'finish', args: { summary: 'Fungsi add dibuat dan diperbaiki; test lulus.', tests_passed: true } }],
];
let mock; let calls = 0; const seenToolResults = [];
test.before(async () => {
  mock = http.createServer((req, res) => {
    let body = ''; req.on('data', (d) => (body += d)); req.on('end', () => {
      res.setHeader('content-type', 'application/json');
      if (req.url.endsWith('/models')) return res.end(JSON.stringify({ data: [{ id: 'openai/gpt-oss-120b' }, { id: 'llama-3.3-70b-versatile' }, { id: 'llama-3.1-8b-instant' }, { id: 'openai/gpt-oss-20b' }] }));
      const j = JSON.parse(body);
      for (const m of j.messages.filter((x) => x.role === 'tool')) seenToolResults.push(m.content);
      const step = script[Math.min(calls++, script.length - 1)];
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: null, tool_calls: step.map((s, i) => ({ id: `c${calls}_${i}`, type: 'function', function: { name: s.name, arguments: JSON.stringify(s.args) } })) }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 100, completion_tokens: 20 } }));
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  config.groqBase = `http://127.0.0.1:${mock.address().port}/openai/v1`;
  config.groqKey = 'test-double-key';
});
test.after(async () => { mock.close(); });

test('agent loop: write → test fails → fix → test passes → approval → PROJECT COMPLETED', async () => {
  const env = await boot();
  const c = client(env.base);
  await c.post('/api/auth/register', { name: 'Agent', email: uniq(), password: 'Sup3rSecret!pw' });
  await c.refreshCsrf();
  const res = await c.post('/api/agent/run', { prompt: 'Buat fungsi add dengan test', mode: 'agent', model: 'openai/gpt-oss-120b' }, { raw: true });
  assert.strictEqual(res.status, 200);
  // read SSE incrementally to answer the approval request
  const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = ''; const events = [];
  for (;;) {
    const { value, done } = await reader.read(); if (done) break;
    buf += dec.decode(value, { stream: true }); let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const blk = buf.slice(0, i); buf = buf.slice(i + 2);
      const ev = (blk.match(/^event: (.*)$/m) || [])[1]; const d = (blk.match(/^data: (.*)$/m) || [])[1];
      if (!ev) continue;
      const data = JSON.parse(d); events.push({ event: ev, data });
      if (ev === 'approval_required') {
        const r = await c.post(`/api/agent/tool-calls/${data.id}/decision`, { approve: true });
        assert.strictEqual(r.status, 200, JSON.stringify(r.data));
      }
    }
  }
  const names = events.map((e) => e.event);
  assert.ok(names.includes('task') && names.includes('tool_call') && names.includes('terminal'), names.join(','));
  const terms = events.filter((e) => e.event === 'terminal');
  assert.notStrictEqual(terms[0].data.exitCode, 0, 'first test run fails');
  assert.strictEqual(terms[1].data.exitCode, 0, 'second test run passes: ' + terms[1].data.stdout);
  assert.ok(names.includes('approval_required'), 'delete_file asked for approval');
  const done = events.find((e) => e.event === 'done');
  assert.ok(done, JSON.stringify(events.filter((e) => e.event === 'error')));
  assert.strictEqual(done.data.status, 'completed');
  assert.strictEqual(done.data.testStatus, 'passed');
  assert.ok(done.data.created.includes('math.js'));
  assert.ok(!done.data.tree.includes('tmp.txt'));
  const zip = await c.get(done.data.downloadUrl, { raw: true });
  assert.strictEqual(zip.status, 200);
  assert.strictEqual(zip.headers.get('content-type'), 'application/zip');
  await env.close();
});
