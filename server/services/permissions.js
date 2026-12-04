'use strict';
const db = require('../db/pool');

/**
 * Tool permission catalog. Every agent tool maps to one of these keys.
 * level: disabled | ask (user approval) | auto. Enforced server-side by toolRegistry before execution.
 */
const CATALOG = {
  terminal:          { label: 'Terminal', description: 'Menjalankan perintah allowlist di sandbox', level: 'auto', timeoutMs: 120000 },
  file_read:         { label: 'File Read', description: 'Membaca isi file workspace', level: 'auto', timeoutMs: 15000 },
  file_write:        { label: 'File Write', description: 'Membuat / menimpa file', level: 'auto', timeoutMs: 15000 },
  file_edit:         { label: 'File Edit', description: 'Mengedit sebagian isi file', level: 'auto', timeoutMs: 15000 },
  file_delete:       { label: 'File Delete', description: 'Menghapus file / folder', level: 'ask', timeoutMs: 15000 },
  directory_listing: { label: 'Directory Listing', description: 'Melihat struktur folder', level: 'auto', timeoutMs: 15000 },
  zip_extract:       { label: 'ZIP Extract', description: 'Mengekstrak ZIP ke workspace', level: 'auto', timeoutMs: 60000 },
  zip_create:        { label: 'ZIP Create', description: 'Mengemas workspace menjadi ZIP', level: 'auto', timeoutMs: 60000 },
  git:               { label: 'Git', description: 'Perintah git lokal (status, diff, commit)', level: 'auto', timeoutMs: 60000 },
  git_push:          { label: 'Git Push', description: 'Push ke remote GitHub', level: 'ask', timeoutMs: 120000 },
  npm:               { label: 'NPM', description: 'npm / npx (install, run)', level: 'auto', timeoutMs: 300000 },
  testing:           { label: 'Testing', description: 'Menjalankan test (npm test, pytest, node --test)', level: 'auto', timeoutMs: 300000 },
  build:             { label: 'Build', description: 'Build project (npm run build, tsc)', level: 'auto', timeoutMs: 300000 },
  project_preview:   { label: 'Project Preview', description: 'Menjalankan dev server untuk preview', level: 'auto', timeoutMs: 15000 },
  network:           { label: 'Network Access', description: 'Akses internet dari sandbox (npm install, git clone)', level: 'ask', timeoutMs: 0 },
  web_research:      { label: 'Web Research', description: 'Pencarian web via Groq browser search', level: 'auto', timeoutMs: 120000 },
};

async function getPermissions(userId) {
  const rows = await db.many('SELECT * FROM agent_permissions WHERE user_id=$1', [userId]);
  const out = {};
  for (const [k, d] of Object.entries(CATALOG)) {
    const r = rows.find((x) => x.tool_name === k);
    out[k] = {
      key: k, label: d.label, description: d.description,
      enabled: r ? r.enabled : true,
      level: r ? r.level : d.level,
      timeoutMs: r ? r.timeout_ms : (d.timeoutMs || 60000),
      workspaceAccess: r ? r.workspace_access : 'project',
      networkAccess: r ? r.network_access : false,
    };
  }
  return out;
}

async function setPermission(userId, key, p) {
  if (!CATALOG[key]) throw Object.assign(new Error('Tool tidak dikenal'), { status: 400 });
  const cur = (await getPermissions(userId))[key];
  const next = { ...cur, ...p };
  if (!['disabled', 'ask', 'auto'].includes(next.level)) throw Object.assign(new Error('level tidak valid'), { status: 422 });
  if (!['project', 'read_only', 'none'].includes(next.workspaceAccess)) throw Object.assign(new Error('workspaceAccess tidak valid'), { status: 422 });
  next.timeoutMs = Math.max(1000, Math.min(900000, Number(next.timeoutMs) || 60000));
  await db.query(`INSERT INTO agent_permissions (user_id, tool_name, enabled, level, timeout_ms, workspace_access, network_access)
    VALUES ($1,$2,$3,$4,$5,$6,$7)
    ON CONFLICT (user_id, tool_name) DO UPDATE SET enabled=EXCLUDED.enabled, level=EXCLUDED.level, timeout_ms=EXCLUDED.timeout_ms,
      workspace_access=EXCLUDED.workspace_access, network_access=EXCLUDED.network_access`,
  [userId, key, !!next.enabled, next.level, next.timeoutMs, next.workspaceAccess, !!next.networkAccess]);
  return (await getPermissions(userId))[key];
}

/** Decide which permission key a shell command maps to. */
function permissionForCommand(argvs) {
  const first = argvs[0] || [];
  const joined = argvs.map((a) => a.join(' ')).join(' && ');
  if (/\b(npm (run )?test|npx (jest|vitest|mocha)|pytest|node --test|php(unit)?\b.*test)/.test(joined)) return 'testing';
  if (/\b(npm run build|tsc\b|npx (tsc|vite build|next build))/.test(joined)) return 'build';
  if (first[0] === 'git') return first[1] === 'push' ? 'git_push' : 'git';
  if (['npm', 'npx'].includes(first[0])) return 'npm';
  return 'terminal';
}

module.exports = { CATALOG, getPermissions, setPermission, permissionForCommand };
