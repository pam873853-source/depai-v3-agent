'use strict';
const { execFileSync } = require('child_process');
const fs = require('fs'); const path = require('path');
const files = [];
(function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (['node_modules', '.git', '.workspaces'].includes(e.name)) continue; const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith('.js')) files.push(p); } })(path.join(__dirname, '..'));
let bad = 0;
for (const f of files) { try { execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' }); } catch (e) { bad++; console.error('✗', f, e.stderr.toString()); } }
console.log(`${files.length - bad}/${files.length} files OK`); process.exit(bad ? 1 : 0);
