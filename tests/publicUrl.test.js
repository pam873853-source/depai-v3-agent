'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { config } = require('../server/config');
const { githubCallbackUrl } = require('../server/lib/publicUrl');

const req = (host, proto = 'https') => ({ protocol: 'http', get: (k) => ({ host, 'x-forwarded-host': host, 'x-forwarded-proto': proto })[k.toLowerCase()] });

test('GitHub callback: localhost env on a real domain → uses the real domain', () => {
  const prev = { ...config.github }; const app = config.appUrl;
  try {
    config.github.callbackUrl = 'http://localhost:3000/api/github/callback'; config.appUrl = 'http://localhost:3000';
    assert.strictEqual(githubCallbackUrl(req('depai.vercel.app')), 'https://depai.vercel.app/api/github/callback');
    assert.strictEqual(githubCallbackUrl(req('localhost:3000', 'http')), 'http://localhost:3000/api/github/callback');
    config.github.callbackUrl = ''; config.appUrl = 'https://depai.example.com';
    assert.strictEqual(githubCallbackUrl(req('depai.vercel.app')), 'https://depai.example.com/api/github/callback');
    config.github.callbackUrl = 'https://custom.example.com/api/github/callback';
    assert.strictEqual(githubCallbackUrl(req('depai.vercel.app')), 'https://custom.example.com/api/github/callback');
  } finally { Object.assign(config.github, prev); config.appUrl = app; }
});
