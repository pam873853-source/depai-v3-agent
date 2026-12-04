'use strict';
const express = require('express');
const db = require('../db/pool');
const { ah, validate, HttpError, assertUuid } = require('../lib/http');
const { audit } = require('../lib/audit');
const { randomToken, safeEqual } = require('../lib/crypto');
const gh = require('../services/github');
const projects = require('../services/projects');
const { executor } = require('../services/executorClient');
const { getPermissions } = require('../services/permissions');
const { config } = require('../config');
const { githubCallbackUrl, isLocal, requestBase } = require('../lib/publicUrl');

const r = express.Router();
const STATE_COOKIE = 'depai_gh_state';

// ---------- OAuth ----------
r.get('/status', ah(async (req, res) => {
  const a = await db.one('SELECT login, avatar_url, scopes, connected_at FROM github_accounts WHERE user_id=$1', [req.user.id]);
  const callbackUrl = githubCallbackUrl(req);
  const warning = isLocal(callbackUrl) && !isLocal(requestBase(req)) ? 'Callback URL masih localhost.' : null;
  res.json({ configured: !!(config.github.clientId && config.github.clientSecret), connected: !!a, account: a, callbackUrl, warning });
}));
r.get('/connect', ah(async (req, res) => {
  const state = randomToken(24);
  res.cookie(STATE_COOKIE, state, { httpOnly: true, sameSite: 'lax', secure: config.isProd, maxAge: 10 * 60 * 1000, path: '/api/github' });
  res.redirect(gh.authorizeUrl(state, githubCallbackUrl(req)));
}));
r.get('/callback', async (req, res) => {
  // Always land back in the app with a readable message instead of a raw JSON error page.
  const back = (q) => res.redirect('/app#/github?' + new URLSearchParams(q));
  const { code, state, error, error_description: desc } = req.query;
  const expected = req.cookies[STATE_COOKIE];
  res.clearCookie(STATE_COOKIE, { path: '/api/github' });
  if (error) return back({ error: error === 'access_denied' ? 'Akses GitHub dibatalkan.' : `GitHub: ${desc || error}`.slice(0, 300) });
  if (!code || !state || !expected || !safeEqual(String(state), expected)) return back({ error: 'Sesi OAuth kedaluwarsa atau tidak valid. Coba Connect GitHub lagi.' });
  try {
    const { token, scopes } = await gh.exchangeCode(String(code), githubCallbackUrl(req));
    const a = await gh.saveAccount(req.user.id, token, scopes);
    await audit(req, 'github.connect', { targetType: 'github_account', targetId: a.id, details: { login: a.login, scopes } });
    back({ connected: '1' });
  } catch (e) {
    console.error('[github] callback gagal:', e.message);
    back({ error: e.message.slice(0, 300) });
  }
});
r.post('/disconnect', ah(async (req, res) => {
  const a = await db.one('SELECT id FROM github_accounts WHERE user_id=$1', [req.user.id]);
  if (a) {
    await db.query('DELETE FROM github_accounts WHERE id=$1', [a.id]); // cascades repos/connections
    await audit(req, 'github.disconnect', { targetType: 'github_account', targetId: a.id });
  }
  res.json({ ok: true });
}));

// ---------- repositories ----------
r.get('/repos', ah(async (req, res) => {
  const a = await db.one('SELECT id FROM github_accounts WHERE user_id=$1', [req.user.id]);
  if (!a) throw new HttpError(400, 'GitHub belum terhubung');
  let rows = await db.many('SELECT id, full_name, default_branch, is_private, html_url, synced_at FROM github_repositories WHERE account_id=$1 ORDER BY synced_at DESC, full_name', [a.id]);
  if (!rows.length || req.query.sync === '1') rows = await gh.syncRepos(req.user.id);
  res.json(rows);
}));
async function repoById(userId, id) {
  assertUuid(id);
  const row = await db.one(`SELECT r.* FROM github_repositories r JOIN github_accounts a ON a.id=r.account_id WHERE r.id=$1 AND a.user_id=$2`, [id, userId]);
  if (!row) throw new HttpError(404, 'Repository tidak ditemukan');
  return row;
}
r.get('/repos/:id/branches', ah(async (req, res) => {
  const repo = await repoById(req.user.id, req.params.id); const a = await gh.account(req.user.id);
  res.json((await gh.gh(a.token, 'GET', `/repos/${repo.full_name}/branches?per_page=100`)).map((b) => ({ name: b.name, sha: b.commit.sha, protected: b.protected })));
}));
r.get('/repos/:id/commits', ah(async (req, res) => {
  const repo = await repoById(req.user.id, req.params.id); const a = await gh.account(req.user.id);
  const branch = gh.validBranch(req.query.branch) ? req.query.branch : repo.default_branch;
  res.json((await gh.gh(a.token, 'GET', `/repos/${repo.full_name}/commits?sha=${encodeURIComponent(branch)}&per_page=30`)).map((c) => ({ sha: c.sha, message: c.commit.message, author: c.commit.author?.name, date: c.commit.author?.date, url: c.html_url })));
}));
r.get('/repos/:id/pulls', ah(async (req, res) => {
  const repo = await repoById(req.user.id, req.params.id); const a = await gh.account(req.user.id);
  res.json((await gh.gh(a.token, 'GET', `/repos/${repo.full_name}/pulls?state=all&per_page=30`)).map((p) => ({ number: p.number, title: p.title, state: p.state, head: p.head.ref, base: p.base.ref, url: p.html_url })));
}));

/** Clone repo into a new isolated project workspace. */
r.post('/repos/:id/clone', ah(async (req, res) => {
  const repo = await repoById(req.user.id, req.params.id); const a = await gh.account(req.user.id);
  const b = validate(req.body, { branch: { type: 'string', max: 200 }, workBranch: { type: 'string', max: 200 }, pushMode: { type: 'string', enum: ['manual', 'auto_push', 'pull_request'], default: 'manual' } });
  const branch = b.branch || repo.default_branch;
  if (!gh.validBranch(branch) || (b.workBranch && !gh.validBranch(b.workBranch))) throw new HttpError(422, 'Nama branch tidak valid');
  const project = await projects.createProject(req.user.id, { name: repo.full_name.split('/')[1], description: `GitHub: ${repo.full_name}`, source: 'github' });
  const r1 = await executor.git(project.workspace_id, { args: ['clone', '--depth', '50', '--branch', branch, `https://github.com/${repo.full_name}.git`, '.'], token: a.token, timeoutMs: 300000 });
  if (r1.exitCode !== 0) { await db.query('UPDATE projects SET deleted_at=now() WHERE id=$1', [project.id]); throw new HttpError(502, 'git clone gagal: ' + r1.stderr.slice(-500)); }
  let workBranch = branch;
  if (b.workBranch && b.workBranch !== branch) {
    const r2 = await executor.git(project.workspace_id, { args: ['checkout', '-b', b.workBranch], network: false });
    if (r2.exitCode !== 0) throw new HttpError(500, 'Gagal membuat branch: ' + r2.stderr);
    workBranch = b.workBranch;
  }
  await db.query(`INSERT INTO github_connections (project_id, repository_id, branch, base_branch, push_mode, last_synced_at) VALUES ($1,$2,$3,$4,$5, now())`, [project.id, repo.id, workBranch, branch, b.pushMode]);
  await db.query('UPDATE projects SET github_repo_id=$2 WHERE id=$1', [project.id, repo.id]);
  const fresh = await projects.getProject(req.user.id, project.id);
  await projects.saveVersion(fresh, { message: `Clone ${repo.full_name}@${branch}`, createdBy: 'import' });
  await audit(req, 'github.clone', { targetType: 'project', targetId: project.id, details: { repo: repo.full_name, branch } });
  res.status(201).json({ projectId: project.id, name: project.name, branch: workBranch });
}));

// ---------- project-level git operations ----------
async function conn(req) {
  const p = await projects.getProject(req.user.id, assertUuid(req.params.projectId));
  const c = await db.one(`SELECT gc.*, gr.full_name, gr.default_branch, gr.html_url FROM github_connections gc JOIN github_repositories gr ON gr.id=gc.repository_id WHERE gc.project_id=$1`, [p.id]);
  if (!c) throw new HttpError(400, 'Project ini belum terhubung ke repository GitHub');
  return { p, c };
}
const git = (p, args, extra = {}) => executor.git(p.workspace_id, { args, network: false, ...extra });

r.get('/projects/:projectId/status', ah(async (req, res) => {
  const { p, c } = await conn(req);
  const st = await git(p, ['status', '--porcelain=v1', '-b']);
  const files = st.stdout.split('\n').filter((l) => l && !l.startsWith('##')).map((l) => ({ status: l.slice(0, 2).trim(), path: l.slice(3) }));
  res.json({ repo: c.full_name, branch: c.branch, baseBranch: c.base_branch, pushMode: c.push_mode, header: st.stdout.split('\n')[0], files });
}));
r.get('/projects/:projectId/diff', ah(async (req, res) => {
  const { p } = await conn(req);
  await git(p, ['add', '-A', '--intent-to-add']);
  const d = await git(p, ['diff', '--no-color', 'HEAD']);
  const stat = await git(p, ['diff', '--stat', 'HEAD']);
  res.json({ diff: d.stdout.slice(0, 500000), stat: stat.stdout });
}));
r.get('/projects/:projectId/log', ah(async (req, res) => {
  const { p } = await conn(req);
  const l = await git(p, ['log', '-n', '30', '--pretty=format:%H%x1f%an%x1f%ad%x1f%s', '--date=iso']);
  res.json(l.stdout.split('\n').filter(Boolean).map((x) => { const [sha, author, date, message] = x.split('\x1f'); return { sha, author, date, message }; }));
}));
r.post('/projects/:projectId/branch', ah(async (req, res) => {
  const { p, c } = await conn(req);
  const b = validate(req.body, { name: { type: 'string', required: true, max: 200 } });
  if (!gh.validBranch(b.name)) throw new HttpError(422, 'Nama branch tidak valid');
  const r1 = await git(p, ['checkout', '-B', b.name]);
  if (r1.exitCode !== 0) throw new HttpError(400, r1.stderr);
  await db.query('UPDATE github_connections SET branch=$2 WHERE id=$1', [c.id, b.name]);
  res.json({ branch: b.name });
}));
r.patch('/projects/:projectId/settings', ah(async (req, res) => {
  const { c } = await conn(req);
  const b = validate(req.body, { pushMode: { type: 'string', enum: ['manual', 'auto_push', 'pull_request'], required: true } });
  await db.query('UPDATE github_connections SET push_mode=$2 WHERE id=$1', [c.id, b.pushMode]);
  await audit(req, 'github.push_mode', { targetType: 'github_connection', targetId: c.id, details: b });
  res.json({ ok: true, pushMode: b.pushMode });
}));
r.post('/projects/:projectId/commit', ah(async (req, res) => {
  const { p, c } = await conn(req);
  const settings = await db.one('SELECT commit_settings FROM user_settings WHERE user_id=$1', [req.user.id]);
  const b = validate(req.body, { message: { type: 'string', required: true, min: 1, max: 2000 } });
  await git(p, ['add', '-A']);
  const msg = (settings?.commit_settings?.messagePrefix || '') + b.message;
  const r1 = await git(p, ['commit', '-m', msg], { authorName: settings?.commit_settings?.authorName || req.user.name, authorEmail: req.user.email });
  if (r1.exitCode !== 0) throw new HttpError(400, /nothing to commit/.test(r1.stdout) ? 'Tidak ada perubahan untuk di-commit' : r1.stderr || r1.stdout);
  const sha = (await git(p, ['rev-parse', 'HEAD'])).stdout.trim();
  const files = (await git(p, ['show', '--name-only', '--pretty=format:', 'HEAD'])).stdout.split('\n').filter(Boolean).length;
  await db.query(`INSERT INTO github_commits (connection_id, sha, branch, message, files_changed) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [c.id, sha, c.branch, msg, files]);
  res.json({ sha, message: msg, filesChanged: files });
}));
/** Push summary — must be shown to the user before pushing. */
r.get('/projects/:projectId/push-preview', ah(async (req, res) => {
  const { p, c } = await conn(req);
  const a = await gh.account(req.user.id);
  await executor.git(p.workspace_id, { args: ['fetch', 'origin', c.branch], token: a.token }).catch(() => null);
  const ahead = await git(p, ['log', '--oneline', `origin/${c.branch}..HEAD`]);
  const aheadBase = ahead.exitCode === 0 ? ahead : await git(p, ['log', '--oneline', '-n', '20', 'HEAD']);
  const stat = await git(p, ['diff', '--stat', ahead.exitCode === 0 ? `origin/${c.branch}` : 'HEAD~1', 'HEAD']);
  res.json({ repo: c.full_name, branch: c.branch, baseBranch: c.base_branch, isDefaultBranch: c.branch === c.default_branch, commits: aheadBase.stdout.split('\n').filter(Boolean), stat: stat.stdout, pushMode: c.push_mode });
}));
r.post('/projects/:projectId/push', ah(async (req, res) => {
  const { p, c } = await conn(req);
  const b = validate(req.body, { confirm: { type: 'boolean', required: true }, branch: { type: 'string', required: true } });
  if (!b.confirm || b.branch !== c.branch) throw new HttpError(400, 'Konfirmasi push dan branch tujuan wajib sesuai ringkasan');
  const perms = await getPermissions(req.user.id);
  if (!perms.git_push.enabled || perms.git_push.level === 'disabled') throw new HttpError(403, 'Git Push dinonaktifkan di Settings');
  const settings = await db.one('SELECT branch_settings FROM user_settings WHERE user_id=$1', [req.user.id]);
  if (c.branch === c.default_branch && settings?.branch_settings?.protectDefault !== false && req.body.allowDefaultBranch !== true)
    throw new HttpError(409, `Push langsung ke branch utama (${c.branch}) diblokir. Buat branch baru / Pull Request, atau kirim allowDefaultBranch=true.`);
  const a = await gh.account(req.user.id);
  const r1 = await executor.git(p.workspace_id, { args: ['push', '-u', 'origin', `HEAD:refs/heads/${c.branch}`], token: a.token, timeoutMs: 180000 });
  if (r1.exitCode !== 0) throw new HttpError(502, 'git push gagal: ' + r1.stderr.slice(-800));
  await db.query(`UPDATE github_commits SET pushed=true WHERE connection_id=$1 AND branch=$2`, [c.id, c.branch]);
  await db.query('UPDATE github_connections SET last_synced_at=now() WHERE id=$1', [c.id]);
  await audit(req, 'github.push', { targetType: 'github_connection', targetId: c.id, details: { repo: c.full_name, branch: c.branch } });
  res.json({ ok: true, output: r1.stderr.slice(-1000) });
}));
r.post('/projects/:projectId/pull', ah(async (req, res) => {
  const { p, c } = await conn(req);
  const a = await gh.account(req.user.id);
  const r1 = await executor.git(p.workspace_id, { args: ['pull', '--no-rebase', 'origin', c.branch], token: a.token });
  if (r1.exitCode !== 0) throw new HttpError(409, 'git pull gagal: ' + (r1.stderr || r1.stdout).slice(-800));
  await db.query('UPDATE github_connections SET last_synced_at=now() WHERE id=$1', [c.id]);
  await projects.saveVersion(p, { message: `Pull origin/${c.branch}`, createdBy: 'import' });
  res.json({ ok: true, output: r1.stdout.slice(-2000) });
}));
r.post('/projects/:projectId/pull-request', ah(async (req, res) => {
  const { c } = await conn(req);
  const b = validate(req.body, { title: { type: 'string', required: true, max: 250 }, body: { type: 'string', max: 20000, default: '' }, base: { type: 'string', max: 200 } });
  const a = await gh.account(req.user.id);
  const base = b.base || c.base_branch;
  if (base === c.branch) throw new HttpError(400, 'Branch head dan base sama. Buat branch kerja terlebih dahulu.');
  const pr = await gh.gh(a.token, 'POST', `/repos/${c.full_name}/pulls`, { title: b.title, body: b.body, head: c.branch, base });
  await db.query(`INSERT INTO github_pull_requests (connection_id, number, title, head_branch, base_branch, state, html_url) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`, [c.id, pr.number, pr.title, c.branch, base, pr.state, pr.html_url]);
  await audit(req, 'github.pull_request', { targetType: 'github_connection', targetId: c.id, details: { number: pr.number } });
  res.status(201).json({ number: pr.number, url: pr.html_url });
}));
r.post('/projects/:projectId/sync', ah(async (req, res) => {
  const { p, c } = await conn(req);
  const a = await gh.account(req.user.id);
  const f = await executor.git(p.workspace_id, { args: ['fetch', 'origin'], token: a.token });
  const st = await git(p, ['status', '-sb']);
  await db.query('UPDATE github_connections SET last_synced_at=now() WHERE id=$1', [c.id]);
  res.json({ ok: f.exitCode === 0, status: st.stdout.split('\n')[0], error: f.exitCode ? f.stderr : undefined });
}));

/** Link an existing (template/agent/ZIP) project to an existing repo or a newly created repo. */
r.post('/projects/:projectId/link', ah(async (req, res) => {
  const p = await projects.getProject(req.user.id, assertUuid(req.params.projectId));
  const existing = await db.one('SELECT id FROM github_connections WHERE project_id=$1', [p.id]);
  if (existing) throw new HttpError(409, 'Project sudah terhubung ke repository');
  const b = validate(req.body, { repoId: { type: 'string' }, createName: { type: 'string', max: 100 }, private: { type: 'boolean', default: true }, branch: { type: 'string', max: 200 } });
  const a = await gh.account(req.user.id);
  let repo;
  if (b.createName) {
    if (!/^[A-Za-z0-9._-]{1,100}$/.test(b.createName)) throw new HttpError(422, 'Nama repository tidak valid');
    const created = await gh.gh(a.token, 'POST', '/user/repos', { name: b.createName, private: b.private, auto_init: false, description: p.description || `Dibuat dengan DEPAI V3.0` });
    repo = await db.one(`INSERT INTO github_repositories (account_id, github_repo_id, full_name, default_branch, is_private, html_url, synced_at) VALUES ($1,$2,$3,$4,$5,$6, now())
      ON CONFLICT (account_id, github_repo_id) DO UPDATE SET full_name=EXCLUDED.full_name, synced_at=now() RETURNING *`, [a.id, created.id, created.full_name, created.default_branch || 'main', created.private, created.html_url]);
  } else if (b.repoId) repo = await repoById(req.user.id, b.repoId);
  else throw new HttpError(422, 'Kirim repoId atau createName');
  const branch = b.branch || (b.createName ? repo.default_branch : `depai/${new Date().toISOString().slice(0, 10)}-${p.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 30)}`);
  if (!gh.validBranch(branch)) throw new HttpError(422, 'Nama branch tidak valid');
  const run = async (args, extra) => { const x = await executor.git(p.workspace_id, { args, network: false, ...extra }); if (x.exitCode !== 0) throw new HttpError(500, `git ${args[0]} gagal: ${(x.stderr || x.stdout).slice(-500)}`); return x; };
  const isRepo = (await executor.git(p.workspace_id, { args: ['rev-parse', '--is-inside-work-tree'], network: false })).exitCode === 0;
  if (!isRepo) await run(['init']);
  await executor.git(p.workspace_id, { args: ['remote', 'remove', 'origin'], network: false });
  await run(['remote', 'add', 'origin', `https://github.com/${repo.full_name}.git`]);
  if (!b.createName) {
    // Base our work on the remote default branch history so a PR is possible.
    const f = await executor.git(p.workspace_id, { args: ['fetch', 'origin', repo.default_branch], token: a.token, timeoutMs: 120000 });
    if (f.exitCode === 0 && !isRepo) { await run(['reset', '--soft', `origin/${repo.default_branch}`]); }
  }
  await run(['checkout', '-B', branch]);
  await db.query(`INSERT INTO github_connections (project_id, repository_id, branch, base_branch, push_mode) VALUES ($1,$2,$3,$4,'manual')`, [p.id, repo.id, branch, repo.default_branch]);
  await db.query('UPDATE projects SET github_repo_id=$2 WHERE id=$1', [p.id, repo.id]);
  await audit(req, 'github.link', { targetType: 'project', targetId: p.id, details: { repo: repo.full_name, branch, created: !!b.createName } });
  res.status(201).json({ repo: repo.full_name, branch, htmlUrl: repo.html_url });
}));

module.exports = r;
