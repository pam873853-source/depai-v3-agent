'use strict';
/** GitHub OAuth App + REST API v3. Tokens are AES-GCM encrypted at rest and only decrypted server-side. */
const db = require('../db/pool');
const { config } = require('../config');
const { encrypt, decrypt } = require('../lib/crypto');
const { HttpError } = require('../lib/http');

const API = 'https://api.github.com';
const SCOPES = 'repo read:user'; // `repo` is the minimum OAuth scope that allows push/PR on private repos

function authorizeUrl(state) {
  if (!config.github.clientId) throw new HttpError(503, 'GitHub OAuth belum dikonfigurasi (GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET)');
  const u = new URL('https://github.com/login/oauth/authorize');
  u.searchParams.set('client_id', config.github.clientId);
  u.searchParams.set('redirect_uri', config.github.callbackUrl);
  u.searchParams.set('scope', SCOPES);
  u.searchParams.set('state', state);
  u.searchParams.set('allow_signup', 'false');
  return u.toString();
}
async function exchangeCode(code) {
  const r = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST', headers: { accept: 'application/json', 'content-type': 'application/json' },
    body: JSON.stringify({ client_id: config.github.clientId, client_secret: config.github.clientSecret, code, redirect_uri: config.github.callbackUrl }),
  });
  const j = await r.json();
  if (!j.access_token) throw new HttpError(400, 'GitHub OAuth gagal: ' + (j.error_description || j.error || 'unknown'));
  return { token: j.access_token, scopes: (j.scope || '').split(',').filter(Boolean) };
}

async function gh(token, method, path, body) {
  const r = await fetch(API + path, {
    method, headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'user-agent': 'DEPAI-V3', ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch { j = t; }
  if (!r.ok) throw new HttpError(r.status === 401 ? 401 : r.status >= 500 ? 502 : r.status, `GitHub API ${r.status}: ${j?.message || t}`.slice(0, 400));
  return j;
}

async function saveAccount(userId, token, scopes) {
  const u = await gh(token, 'GET', '/user');
  return db.one(`INSERT INTO github_accounts (user_id, github_user_id, login, avatar_url, encrypted_token, scopes) VALUES ($1,$2,$3,$4,$5,$6)
    ON CONFLICT (user_id) DO UPDATE SET github_user_id=EXCLUDED.github_user_id, login=EXCLUDED.login, avatar_url=EXCLUDED.avatar_url,
      encrypted_token=EXCLUDED.encrypted_token, scopes=EXCLUDED.scopes, connected_at=now() RETURNING id, login, avatar_url, scopes`,
  [userId, u.id, u.login, u.avatar_url, encrypt(token), scopes]);
}
async function account(userId) {
  const a = await db.one('SELECT * FROM github_accounts WHERE user_id=$1', [userId]);
  if (!a) throw new HttpError(400, 'GitHub belum terhubung. Klik Connect GitHub.');
  return { ...a, token: decrypt(a.encrypted_token) };
}

async function syncRepos(userId) {
  const a = await account(userId);
  const repos = [];
  for (let page = 1; page <= 5; page++) {
    const batch = await gh(a.token, 'GET', `/user/repos?per_page=100&page=${page}&sort=updated&affiliation=owner,collaborator,organization_member`);
    repos.push(...batch); if (batch.length < 100) break;
  }
  for (const r of repos) {
    await db.query(`INSERT INTO github_repositories (account_id, github_repo_id, full_name, default_branch, is_private, html_url, synced_at) VALUES ($1,$2,$3,$4,$5,$6, now())
      ON CONFLICT (account_id, github_repo_id) DO UPDATE SET full_name=EXCLUDED.full_name, default_branch=EXCLUDED.default_branch, is_private=EXCLUDED.is_private, html_url=EXCLUDED.html_url, synced_at=now()`,
    [a.id, r.id, r.full_name, r.default_branch || 'main', r.private, r.html_url]);
  }
  return db.many('SELECT id, full_name, default_branch, is_private, html_url, synced_at FROM github_repositories WHERE account_id=$1 ORDER BY synced_at DESC, full_name', [a.id]);
}
const validFull = (s) => /^[\w.-]+\/[\w.-]+$/.test(s);
const validBranch = (s) => typeof s === 'string' && /^[\w./-]{1,200}$/.test(s) && !s.includes('..') && !s.startsWith('-');

module.exports = { authorizeUrl, exchangeCode, gh, saveAccount, account, syncRepos, validFull, validBranch, SCOPES };
