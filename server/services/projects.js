'use strict';
const crypto = require('crypto');
const db = require('../db/pool');
const { executor } = require('./executorClient');
const { HttpError } = require('../lib/http');
const templates = require('./templates');

async function createProject(userId, { name, description, source = 'blank', template }) {
  const workspaceId = 'p_' + crypto.randomBytes(10).toString('hex');
  const p = await db.one(`INSERT INTO projects (user_id, name, description, source, template, workspace_id)
    VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`, [userId, name, description || null, source, template || null, workspaceId]);
  try { await executor.init(workspaceId); } catch (e) {
    // Don't leave an empty project behind when the execution service is down.
    await db.query('DELETE FROM projects WHERE id=$1', [p.id]).catch(() => {});
    throw e;
  }
  if (template) {
    const t = templates.get(template);
    if (!t) throw new HttpError(400, 'Template tidak dikenal');
    for (const [path, content] of Object.entries(t.files(name))) await executor.write(workspaceId, path, content);
    await saveVersion(p, { message: `Dibuat dari template ${t.name}`, createdBy: 'import' });
  }
  return p;
}

async function getProject(userId, id) {
  const p = await db.one('SELECT * FROM projects WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL', [id, userId]);
  if (!p) throw new HttpError(404, 'Project tidak ditemukan');
  return p;
}

/** Make sure the executor workspace exists; rehydrate from latest DB snapshot if the executor lost it. */
async function ensureWorkspace(project) {
  const t = await executor.tree(project.workspace_id);
  if (t.entries.filter((e) => e.path !== '.home').length === 0 && project.current_version > 0) {
    const snap = await db.one(`SELECT s.files FROM project_snapshots s JOIN project_versions v ON v.id=s.version_id
      WHERE v.project_id=$1 ORDER BY v.version DESC LIMIT 1`, [project.id]);
    if (snap?.files?.length) await executor.restore(project.workspace_id, snap.files, false);
  }
}

/** Persist a version: snapshot all files from the executor → project_files, project_versions, project_snapshots (one transaction). */
async function saveVersion(project, { message = '', createdBy = 'user', taskId = null, changes } = {}) {
  const files = await executor.snapshot(project.workspace_id);
  return db.tx(async (t) => {
    const prev = await t.many('SELECT path, sha256 FROM project_files WHERE project_id=$1', [project.id]);
    const prevMap = new Map(prev.map((r) => [r.path, r.sha256]));
    const nowPaths = new Set(files.map((f) => f.path));
    let created = 0; let changed = 0;
    for (const f of files) {
      const old = prevMap.get(f.path);
      if (old === undefined) created++; else if (old !== f.sha256) changed++;
      if (old !== f.sha256) {
        await t.query(`INSERT INTO project_files (project_id, path, content, is_binary, size_bytes, sha256) VALUES ($1,$2,$3,$4,$5,$6)
          ON CONFLICT (project_id, path) DO UPDATE SET content=EXCLUDED.content, is_binary=EXCLUDED.is_binary, size_bytes=EXCLUDED.size_bytes, sha256=EXCLUDED.sha256`,
        [project.id, f.path, f.encoding === 'utf8' ? f.content : null, f.encoding !== 'utf8', f.size, f.sha256]);
      }
    }
    const removed = prev.filter((r) => !nowPaths.has(r.path)).map((r) => r.path);
    if (removed.length) await t.query('DELETE FROM project_files WHERE project_id=$1 AND path = ANY($2::text[])', [project.id, removed]);
    const { v } = await t.one('SELECT COALESCE(MAX(version),0)+1 AS v FROM project_versions WHERE project_id=$1', [project.id]);
    const ver = await t.one(`INSERT INTO project_versions (project_id, version, message, created_by, task_id, files_created, files_changed, files_deleted, manifest)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
    [project.id, v, message.slice(0, 500), createdBy, taskId, changes ? changes.created.size : created, changes ? changes.modified.size : changed, removed.length,
      JSON.stringify(files.map((f) => ({ path: f.path, size: f.size, sha256: f.sha256 })))]);
    await t.query('INSERT INTO project_snapshots (version_id, project_id, files, total_bytes) VALUES ($1,$2,$3,$4)',
      [ver.id, project.id, JSON.stringify(files.map((f) => ({ path: f.path, content: f.content, encoding: f.encoding }))), files.reduce((s, f) => s + f.size, 0)]);
    await t.query('UPDATE projects SET current_version=$2, file_count=$3 WHERE id=$1', [project.id, v, files.length]);
    return ver;
  });
}

async function restoreVersion(project, version) {
  const snap = await db.one(`SELECT s.files, v.version FROM project_snapshots s JOIN project_versions v ON v.id=s.version_id WHERE v.project_id=$1 AND v.version=$2`, [project.id, version]);
  if (!snap) throw new HttpError(404, 'Versi tidak ditemukan');
  await executor.restore(project.workspace_id, snap.files, true);
  return saveVersion(project, { message: `Restore ke versi ${version}`, createdBy: 'restore' });
}

module.exports = { createProject, getProject, ensureWorkspace, saveVersion, restoreVersion };
