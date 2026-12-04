'use strict';
// Verifies the exact request DEPAI sends to the Resend API (POST /emails, Bearer key, JSON body) against a
// local test double that mimics Resend's documented responses. Real delivery needs a real RESEND_API_KEY.
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const { config } = require('../server/config');
const mailer = require('../server/services/mailer');

test('mailer: sends via Resend API and surfaces Resend errors', async () => {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let raw = ''; req.on('data', (c) => (raw += c));
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, type: req.headers['content-type'], body: JSON.parse(raw) });
      if (req.headers.authorization !== 'Bearer re_test_123') { res.writeHead(401, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ statusCode: 401, name: 'validation_error', message: 'API key is invalid' })); }
      res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ id: '49a3999c-0ce1-4ea6-ab68-afcd6dc2e794' }));
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const saved = { ...config.resend };
  try {
    config.resend.baseUrl = `http://127.0.0.1:${srv.address().port}`;
    config.resend.apiKey = '';
    assert.equal(mailer.configured(), false);
    assert.deepEqual(await mailer.sendMail({ to: 'a@b.test', subject: 's', text: 't' }), { sent: false });
    assert.equal(seen.length, 0, 'no request without key');

    config.resend.apiKey = 're_test_123';
    const ok = await mailer.sendMail({ to: 'user@example.com', subject: 'Reset password DEPAI', text: 'halo' });
    assert.deepEqual(ok, { sent: true, id: '49a3999c-0ce1-4ea6-ab68-afcd6dc2e794' });
    assert.equal(seen[0].method, 'POST'); assert.equal(seen[0].url, '/emails');
    assert.equal(seen[0].auth, 'Bearer re_test_123'); assert.match(seen[0].type, /application\/json/);
    assert.deepEqual(seen[0].body, { from: config.mailFrom, to: ['user@example.com'], subject: 'Reset password DEPAI', text: 'halo' });

    config.resend.apiKey = 're_wrong';
    await assert.rejects(mailer.sendMail({ to: 'x@y.test', subject: 's', text: 't' }), /Resend 401: API key is invalid/);
  } finally { Object.assign(config.resend, saved); srv.close(); }
});
