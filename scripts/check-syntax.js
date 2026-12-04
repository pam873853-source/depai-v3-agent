'use strict';
const { execFileSync } = require('child_process');
const fs = require('fs'); const path = require('path'); const os = require('os');
const files = [];
(function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (['node_modules', '.git', '.workspaces'].includes(e.name)) continue; const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith('.js')) files.push(p); } })(path.join(__dirname, '..'));
let bad = 0;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'depai-check-'));
for (const f of files) { try {
  // Browser ES modules (import/export) are checked as .mjs copies.
  let target = f; if (/^\s*(import|export)\s/m.test(fs.readFileSync(f, 'utf8'))) { target = path.join(tmp, path.basename(f) + '.mjs'); fs.copyFileSync(f, target); }
  execFileSync(process.execPath, ['--check', target], { stdio: 'pipe' }); } catch (e) { bad++; console.error('✗', f, e.stderr.toString()); } }
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`${files.length - bad}/${files.length} files OK`); process.exit(bad ? 1 : 0);
