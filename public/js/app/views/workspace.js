/* Shared workspace: file explorer + editor + terminal + agent activity panel.
   Used by AI Agent, Computer Mode, Multi-Agent, Code Editor, Terminal and File Manager. */
import { get, post, put, del, sse, download, api } from '../api.js';
import { h, icon, icons, toast, fail, confirmBox, prompt, modal, fmtBytes, esc } from '../ui.js';

const MODES = {
  agent: { title: 'AI Agent', agent: true, engine: true, hint: 'Contoh: "Buat REST API todo dengan Express, lengkap dengan test, lalu jalankan test-nya."' },
  computer: { title: 'Computer Mode', agent: true, hint: 'AI mengoperasikan workspace sandbox ini: menulis file, menjalankan terminal, preview. Bukan komputer pribadimu.' },
  multi: { title: 'Multi-Agent', agent: true, multi: true, hint: 'Planner → Research → Coding → Testing ⇄ Debugging → Review → Documentation, berjalan berurutan.' },
  editor: { title: 'Code Editor', agent: false, focus: 'editor' },
  terminal: { title: 'Terminal', agent: false, focus: 'terminal' },
  files: { title: 'File Manager', agent: false, focus: 'files' },
};
const ROLE_ICON = { planner: 'map', researcher: 'search', coder: 'code-2', tester: 'flask-conical', debugger: 'bug', reviewer: 'eye', documenter: 'book-open', orchestrator: 'monitor', opencode: 'square-terminal' };
const ROLE_LABEL = { planner: 'Planner', researcher: 'Research', coder: 'Coding', tester: 'Testing', debugger: 'Debugging', reviewer: 'Review', documenter: 'Documentation' };
const fileIcon = (p) => (/\.(js|ts|jsx|tsx|py|php|sql|css|html|json)$/.test(p) ? 'file-code-2' : /\.(md|txt)$/.test(p) ? 'file-text' : /\.(png|jpe?g|gif|svg|webp|ico)$/.test(p) ? 'image' : 'file');

export async function render(root, { mode, params, embedded = false, onProject }) {
  const M = MODES[mode];
  let projects = await get('/api/projects');
  let pid = params[0] || sessionStorage.getItem('depai.lastProject') || projects[0]?.id || null;
  if (pid && !projects.some((p) => p.id === pid)) pid = projects[0]?.id || null;

  // ---------- empty state ----------
  if (!pid && !M.agent) {
    root.append(h('div', { class: 'page' }, h('div', { class: 'card' }, h('div', { class: 'empty' }, icon('folder-plus'), h('div', {}, 'Belum ada project. Buat dari template atau upload ZIP.'),
      h('div', { class: 'row', style: { justifyContent: 'center', marginTop: '14px' } }, h('a', { class: 'btn btn-primary', href: '#/builder' }, 'Project Builder'), h('a', { class: 'btn', href: '#/zip' }, 'Upload ZIP'))))));
    return;
  }

  // ---------- layout ----------
  const projSel = h('select', { class: 'input', style: { height: '30px', fontSize: '12.5px', padding: '0 6px', maxWidth: '100%' }, 'aria-label': 'Project' });
  const fillProj = () => { projSel.innerHTML = ''; if (M.agent) projSel.append(h('option', { value: '' }, '+ Project baru (otomatis)')); for (const p of projects) projSel.append(h('option', { value: p.id }, p.name)); projSel.value = pid || ''; };
  fillProj();
  const tree = h('div', { class: 'tree', role: 'tree' });
  const filesPane = h('section', { class: 'ws-files' },
    h('div', { class: 'ws-h' }, h('span', {}, 'EXPLORER'), h('div', { class: 'row', style: { gap: '2px' } },
      h('button', { class: 'btn btn-ghost btn-sm btn-icon', title: 'File baru', onclick: () => newFile() }, icon('file-plus')),
      h('button', { class: 'btn btn-ghost btn-sm btn-icon', title: 'Folder baru', onclick: () => newFolder() }, icon('folder-plus')),
      h('button', { class: 'btn btn-ghost btn-sm btn-icon', title: 'Cari', onclick: () => searchFiles() }, icon('search')),
      h('button', { class: 'btn btn-ghost btn-sm btn-icon', title: 'Refresh', onclick: () => loadTree() }, icon('refresh-cw')))),
    h('div', { style: { padding: '8px' } }, projSel), tree,
    h('div', { class: 'row', style: { padding: '8px', borderTop: '1px solid var(--border)', gap: '6px' } },
      h('button', { class: 'btn btn-sm grow', title: 'Download ZIP (tanpa .env / node_modules)', onclick: () => pid && download(`/api/projects/${pid}/export`, 'project.zip').then((r) => toast(`ZIP: ${r.files} file`, 'ok')).catch(fail) }, icon('download'), 'ZIP'),
      h('button', { class: 'btn btn-sm grow', title: 'Preview', onclick: () => openPreview() }, icon('play'), 'Preview')));
  const tabs = h('div', { class: 'ed-tabs' });
  const gut = h('div', { class: 'gut' }); const ta = h('textarea', { spellcheck: 'false', 'aria-label': 'Editor kode', wrap: 'off' });
  const edBody = h('div', { class: 'editor' }, gut, ta);
  const edEmpty = h('div', { class: 'ed-empty' }, h('div', {}, icon('code-2'), h('p', {}, 'Pilih file di Explorer untuk mulai mengedit.'), h('p', { class: 'tiny muted' }, 'Ctrl/⌘ + S untuk menyimpan')));
  const saveBtn = h('button', { class: 'btn btn-sm', onclick: () => save() }, icon('save'), 'Simpan');
  const editorPane = h('section', { class: 'ws-editor' }, h('div', { class: 'row', style: { borderBottom: '1px solid var(--border)', gap: 0 } }, h('div', { class: 'grow', style: { overflow: 'auto' } }, tabs), h('div', { style: { padding: '0 8px' } }, saveBtn)), edEmpty, edBody);
  edBody.hidden = true;
  const termOut = h('div', { class: 'term-out', role: 'log', 'aria-live': 'polite' });
  const termIn = h('input', { placeholder: 'npm test · node index.js · ls -la · git status', 'aria-label': 'Perintah terminal', autocomplete: 'off' });
  const termStop = h('button', { class: 'btn btn-ghost btn-sm', hidden: true, onclick: () => termCtl?.abort() }, icon('square'), 'Stop');
  const termPane = h('section', { class: 'ws-term' },
    h('div', { class: 'ws-h' }, h('span', {}, 'TERMINAL · SANDBOX'), h('div', { class: 'row', style: { gap: '2px' } }, termStop,
      h('button', { class: 'btn btn-ghost btn-sm', title: 'Riwayat', onclick: () => termHistory() }, icon('history')),
      h('button', { class: 'btn btn-ghost btn-sm', title: 'Proses background', onclick: () => processes() }, icon('activity')),
      h('button', { class: 'btn btn-ghost btn-sm', title: 'Bersihkan', onclick: () => (termOut.innerHTML = '') }, icon('trash-2')))),
    termOut, h('div', { class: 'term-in' }, h('span', {}, '$'), termIn));

  const act = h('div', { class: 'act', role: 'log' });
  const pipeline = h('div', { class: 'pipeline', hidden: !M.multi });
  const prog = h('div', { class: 'prog' }, h('i', { style: { width: '0%' } }));
  const statusTxt = h('span', { class: 'tiny muted' }, 'Siap');
  const promptTa = h('textarea', { placeholder: M.hint || '', 'aria-label': 'Instruksi untuk agent' });
  const pending = sessionStorage.getItem('depai.pendingPrompt'); if (pending) { promptTa.value = pending; sessionStorage.removeItem('depai.pendingPrompt'); }
  const modelSel = h('select', { class: 'input', style: { height: '32px', fontSize: '13px' }, 'aria-label': 'Model' }, h('option', { value: 'auto' }, 'Auto Model Router'));
  const engineSel = h('select', { class: 'input', style: { height: '32px', fontSize: '13px' }, 'aria-label': 'Engine', hidden: !M.engine }, h('option', { value: 'agent' }, 'DEPAI Agent (Groq)'), h('option', { value: 'opencode' }, 'OpenCode'));
  const runBtn = h('button', { class: 'btn btn-primary btn-sm', onclick: () => runAgent() }, icon('play'), 'Jalankan');
  const stopBtn = h('button', { class: 'btn btn-danger btn-sm', hidden: true, onclick: () => stopAgent() }, icon('square'), 'Stop');
  const agentPane = h('section', { class: 'ws-agent' },
    h('div', { class: 'ws-h' }, h('span', {}, M.multi ? 'MULTI-AGENT WORKFLOW' : mode === 'computer' ? 'COMPUTER MODE · AGENT ACTIVITY' : 'AGENT ACTIVITY'), statusTxt),
    h('div', { style: { padding: '8px 10px' } }, prog), pipeline, act,
    h('div', { class: 'agent-in' }, promptTa, h('div', { class: 'row', style: { marginTop: '8px' } }, engineSel, modelSel, h('span', { class: 'grow' }), stopBtn, runBtn)));

  const ws = h('div', { class: 'ws' }, filesPane, editorPane, termPane, M.agent ? agentPane : null);
  if (!M.agent) { ws.style.gridTemplateColumns = '260px 1fr'; termPane.style.gridColumn = '2/3'; editorPane.style.borderRight = 'none'; termPane.style.borderRight = 'none'; }
  if (mode === 'terminal') { ws.style.gridTemplateRows = '1fr 1fr'; }
  root.append(ws);
  if (mode === 'computer') act.append(h('div', { class: 'ev' }, h('div', { class: 'eh' }, icon('shield'), h('b', {}, 'Sandbox server terisolasi')), h('div', { class: 'tiny muted', style: { marginTop: '4px' } }, 'Computer Mode menjalankan perintah di workspace sandbox di server (namespace terisolasi, tanpa akses file host). AI tidak mengendalikan komputer pribadimu. Aksi berisiko memerlukan persetujuan.')));

  // ---------- models ----------
  get('/api/manage/models').then((d) => { for (const m of d.models.filter((x) => x.enabled && x.supportsTools && x.available !== false)) modelSel.append(h('option', { value: m.modelId }, `${m.name} · ${m.category}`)); }).catch(() => {});

  // ---------- tree ----------
  let entries = []; const open = new Map(); let active = null; const expanded = new Set(['']); const changed = new Set();
  async function loadTree() {
    if (!pid) { tree.innerHTML = ''; tree.append(h('div', { class: 'muted small', style: { padding: '8px' } }, 'Project akan dibuat otomatis saat agent dijalankan.')); return; }
    try { entries = (await get(`/api/projects/${pid}/tree`)).entries; drawTree(); } catch (e) { fail(e); }
  }
  function drawTree() {
    tree.innerHTML = '';
    const kids = (dir) => entries.filter((e) => (e.path.includes('/') ? e.path.slice(0, e.path.lastIndexOf('/')) : '') === dir).sort((a, b) => (a.type === b.type ? a.path.localeCompare(b.path) : a.type === 'dir' ? -1 : 1));
    const walk = (dir, depth) => {
      for (const e of kids(dir)) {
        const name = e.path.split('/').pop(); const isDir = e.type === 'dir';
        const row = h('div', { class: `tr ${active === e.path ? 'on' : ''} ${changed.has(e.path) ? 'changed' : ''}`, role: 'treeitem', style: { paddingLeft: `${6 + depth * 14}px` }, title: e.path + (e.size ? ` · ${fmtBytes(e.size)}` : ''),
          onclick: () => { if (isDir) { expanded.has(e.path) ? expanded.delete(e.path) : expanded.add(e.path); drawTree(); } else openFile(e.path); },
          oncontextmenu: (ev) => { ev.preventDefault(); fileMenu(e); } },
        icon(isDir ? (expanded.has(e.path) ? 'folder-open' : 'folder') : fileIcon(name)), h('span', {}, name), e.ignored ? h('span', { class: 'tiny muted' }, ' (ignored)') : null);
        tree.append(row);
        if (isDir && expanded.has(e.path) && !e.ignored) walk(e.path, depth + 1);
      }
    };
    walk('', 0);
    if (!entries.length) tree.append(h('div', { class: 'muted small', style: { padding: '8px' } }, 'Workspace kosong.'));
    icons(tree);
  }
  async function fileMenu(e) {
    const v = await modal(e.path, h('p', { class: 'muted small' }, e.type === 'dir' ? 'Folder' : `File · ${fmtBytes(e.size || 0)}`), [
      ...(e.type === 'file' ? [{ label: 'Download', value: () => 'dl' }] : []), { label: 'Rename / Pindah', value: () => 'mv' }, { label: 'Hapus', danger: true, value: () => 'rm' }]);
    try {
      if (v === 'dl') { await download(`/api/projects/${pid}/download?path=${encodeURIComponent(e.path)}`, e.path.split('/').pop()); }
      if (v === 'mv') { const to = await prompt('Rename', 'Path baru', e.path); if (to && to !== e.path) { await post(`/api/projects/${pid}/rename`, { from: e.path, to }); closeTab(e.path); loadTree(); } }
      if (v === 'rm' && await confirmBox('Hapus permanen?', `"${e.path}" akan dihapus dari workspace. Kamu bisa memulihkan dari Versions jika sudah ada snapshot.`, 'Hapus', true)) {
        await del(`/api/projects/${pid}/file?path=${encodeURIComponent(e.path)}&confirm=true`); closeTab(e.path); loadTree();
      }
    } catch (err) { fail(err); }
  }
  async function newFile() { if (!pid) return; const p = await prompt('File baru', 'Path (mis. src/utils.js)'); if (!p) return; try { await put(`/api/projects/${pid}/file`, { path: p, content: '' }); await loadTree(); openFile(p); } catch (e) { fail(e); } }
  async function newFolder() { if (!pid) return; const p = await prompt('Folder baru', 'Path (mis. src/components)'); if (!p) return; try { await post(`/api/projects/${pid}/mkdir`, { path: p }); expanded.add(p); loadTree(); } catch (e) { fail(e); } }
  async function searchFiles() {
    if (!pid) return; const q = await prompt('Cari di file', 'Teks'); if (!q) return;
    try {
      const r = { matches: await get(`/api/projects/${pid}/search?q=${encodeURIComponent(q)}`) };
      const list = h('div', { class: 'col', style: { maxHeight: '50vh', overflow: 'auto' } }, ...(r.matches || []).slice(0, 200).map((m) => h('button', { class: 'btn btn-ghost btn-sm', style: { justifyContent: 'flex-start', height: 'auto', padding: '6px', whiteSpace: 'normal', textAlign: 'left' }, onclick: () => { openFile(m.path); document.querySelector('.modal-bg')?.remove(); } }, h('span', { class: 'mono tiny' }, `${m.path}:${m.line}`), h('span', { class: 'tiny muted' }, ' ' + (m.text || '').slice(0, 120)))));
      if (!(r.matches || []).length) list.append(h('div', { class: 'muted' }, 'Tidak ditemukan.'));
      modal(`Hasil: "${q}"`, list);
    } catch (e) { fail(e); }
  }

  // ---------- editor ----------
  function drawTabs() {
    tabs.innerHTML = '';
    for (const [p, f] of open) tabs.append(h('div', { class: `ed-tab ${p === active ? 'on' : ''}`, onclick: () => activate(p), title: p }, h('span', {}, p.split('/').pop()), f.content !== f.saved ? h('span', { class: 'mod', title: 'Belum disimpan' }) : null,
      h('button', { class: 'btn btn-ghost btn-sm btn-icon', style: { width: '20px', height: '20px' }, title: 'Tutup', onclick: (e) => { e.stopPropagation(); closeTab(p); } }, icon('x'))));
    icons(tabs);
  }
  function lines() { const n = ta.value.split('\n').length; gut.textContent = Array.from({ length: n }, (_, i) => i + 1).join('\n'); }
  async function openFile(path) {
    try {
      if (!open.has(path)) {
        const f = await get(`/api/projects/${pid}/file?path=${encodeURIComponent(path)}`);
        if (f.binary) { toast('File biner — gunakan Download.'); return; }
        open.set(path, { content: f.content, saved: f.content });
      }
      activate(path);
    } catch (e) { fail(e); }
  }
  function activate(path) {
    active = path; const f = open.get(path);
    edEmpty.hidden = true; edBody.hidden = false; ta.value = f.content; lines(); drawTabs(); drawTree(); ta.focus();
  }
  function closeTab(path) {
    const f = open.get(path); if (!f) return;
    if (f.content !== f.saved && !window.confirm(`Tutup ${path} tanpa menyimpan?`)) return;
    open.delete(path);
    if (active === path) { active = [...open.keys()].pop() || null; if (active) activate(active); else { edBody.hidden = true; edEmpty.hidden = false; drawTabs(); } } else drawTabs();
  }
  async function save() {
    if (!active) return; const f = open.get(active);
    try { await put(`/api/projects/${pid}/file`, { path: active, content: f.content }); f.saved = f.content; drawTabs(); toast(`Tersimpan: ${active}`, 'ok'); } catch (e) { fail(e); }
  }
  ta.addEventListener('input', () => { const f = open.get(active); if (f) { const was = f.content === f.saved; f.content = ta.value; if (was) drawTabs(); } lines(); });
  ta.addEventListener('scroll', () => { gut.scrollTop = ta.scrollTop; });
  ta.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); save(); }
    if (e.key === 'Tab') { e.preventDefault(); const s = ta.selectionStart; ta.setRangeText('  ', s, ta.selectionEnd, 'end'); ta.dispatchEvent(new Event('input')); }
  });
  async function reloadOpenFiles() {
    for (const [p, f] of open) {
      if (f.content !== f.saved) continue;
      try { const r = await get(`/api/projects/${pid}/file?path=${encodeURIComponent(p)}`); f.content = r.content; f.saved = r.content; if (p === active) { ta.value = r.content; lines(); } } catch { open.delete(p); }
    }
    drawTabs();
  }

  // ---------- terminal ----------
  let termCtl = null; const hist = []; let hi = -1;
  const tw = (text, cls) => { termOut.append(cls ? h('span', { class: cls }, text) : document.createTextNode(text)); termOut.scrollTop = termOut.scrollHeight; };
  async function runCommand(cmd) {
    if (!pid) { toast('Pilih atau buat project dulu', 'err'); return; }
    if (termCtl) return;
    hist.unshift(cmd); hi = -1;
    tw(`$ ${cmd}\n`, 'c'); termCtl = new AbortController(); termStop.hidden = false; termIn.disabled = true;
    try {
      await sse(`/api/projects/${pid}/terminal`, { command: cmd }, (ev, d) => {
        if (ev === 'start' && d.network) tw('[network enabled]\n', 's');
        if (ev === 'data') tw(d.text, d.stream === 'stderr' ? 'e' : '');
        if (ev === 'exit') tw(`\n[exit ${d.exitCode}${d.timedOut ? ' · timeout' : ''} · ${d.durationMs ?? '-'}ms]\n`, 's');
      }, { signal: termCtl.signal });
      loadTree(); reloadOpenFiles();
    } catch (e) { tw(e.message + '\n', 'e'); } finally { termCtl = null; termStop.hidden = true; termIn.disabled = false; termIn.focus(); }
  }
  termIn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && termIn.value.trim()) { const c = termIn.value.trim(); termIn.value = ''; runCommand(c); }
    if (e.key === 'ArrowUp' && hist.length) { hi = Math.min(hi + 1, hist.length - 1); termIn.value = hist[hi]; e.preventDefault(); }
    if (e.key === 'ArrowDown') { hi = Math.max(hi - 1, -1); termIn.value = hi < 0 ? '' : hist[hi]; e.preventDefault(); }
  });
  async function termHistory() {
    if (!pid) return;
    const rows = await get(`/api/projects/${pid}/terminal/history`).catch(fail); if (!rows) return;
    modal('Riwayat terminal', h('div', { class: 'col', style: { maxHeight: '60vh', overflow: 'auto' } }, ...(rows.length ? rows.map((r) => h('div', { class: 'ev' }, h('div', { class: 'eh' }, h('span', { class: `badge ${r.exit_code === 0 ? 'ok' : 'err'}` }, `exit ${r.exit_code ?? '-'}`), h('b', { class: 'mono small' }, r.command), h('span', { class: 'tiny muted' }, r.source)),
      h('pre', {}, (r.stdout || '') + (r.stderr || '')))) : [h('div', { class: 'muted' }, 'Belum ada riwayat.')])));
  }
  async function processes() {
    if (!pid) return;
    const list = await get(`/api/projects/${pid}/processes`).catch(fail); if (!list) return;
    const box = h('div', { class: 'col' });
    const cmd = h('input', { class: 'input', placeholder: 'npm start · node server.js · python3 -m http.server' });
    box.append(h('div', { class: 'row' }, cmd, h('button', { class: 'btn btn-primary', onclick: async () => { try { const p = await post(`/api/projects/${pid}/processes`, { command: cmd.value }); document.querySelector('.modal-bg')?.remove(); showPreview(p.previewUrl, `Proses ${p.pid} · port ${p.port}`); } catch (e) { fail(e); } } }, 'Start')));
    for (const p of list) box.append(h('div', { class: 'ev' }, h('div', { class: 'eh' }, h('span', { class: `badge ${p.status === 'running' ? 'ok' : ''}` }, p.status), h('b', { class: 'mono small grow' }, p.command), h('span', { class: 'tiny muted' }, `:${p.port}`),
      h('button', { class: 'btn btn-sm', onclick: async () => { const l = await get(`/api/projects/${pid}/processes/${p.pid}/logs`); modal(`Log ${p.command}`, h('pre', { class: 'diff' }, (l.logs || []).map((x) => x.text).join(''))); } }, 'Log'),
      p.status === 'running' ? h('button', { class: 'btn btn-sm btn-danger', onclick: async () => { await del(`/api/projects/${pid}/processes/${p.pid}`); document.querySelector('.modal-bg')?.remove(); } }, 'Stop') : null)));
    modal('Proses background & preview', box);
  }
  async function openPreview() {
    if (!pid) return;
    try {
      const [t, procs, tree] = await Promise.all([get(`/api/projects/${pid}/preview-token`), get(`/api/projects/${pid}/processes`), get(`/api/projects/${pid}/tree`)]);
      const running = procs.find((x) => x.status === 'running');
      if (running) return showPreview(`${t.processBase}${running.pid}/`, `Proses ${running.pid} · ${running.command} · port ${running.port}`);
      const has = (f) => tree.entries.some((e) => e.path === f);
      let cmd = null;
      if (has('package.json')) {
        const pkg = JSON.parse((await get(`/api/projects/${pid}/file?path=package.json`)).content || '{}');
        cmd = pkg.scripts?.dev ? 'npm run dev' : pkg.scripts?.start ? 'npm start' : null;
        if (cmd && pkg.dependencies && !tree.entries.some((e) => e.path === 'node_modules')) {
          if (!(await confirmBox('Dependency belum terpasang', `Jalankan "npm install" dulu di terminal, lalu Preview lagi. Tetap jalankan "${cmd}" sekarang?`, 'Tetap jalankan'))) return;
        }
      } else if (has('main.py') && has('requirements.txt')) cmd = 'python3 -m uvicorn main:app --host 127.0.0.1 --port $PORT';
      else if (has('index.php')) cmd = 'php -S 127.0.0.1:$PORT';
      if (!cmd) return showPreview(t.staticUrl, 'Preview statis (index.html)');
      const proc = await post(`/api/projects/${pid}/processes`, { command: cmd });
      toast(`Menjalankan "${cmd}" di sandbox (port ${proc.port})…`);
      await new Promise((r) => setTimeout(r, 1500));
      showPreview(proc.previewUrl, `Proses ${proc.pid} · ${cmd} · port ${proc.port}`);
    } catch (e) { fail(e); }
  }
  function showPreview(url, label) {
    const frame = h('iframe', { class: 'preview-frame', src: url, sandbox: 'allow-scripts allow-forms', title: 'Preview project' });
    const box = h('div', { style: { height: '65vh', border: '1px solid var(--border)', borderRadius: '10px', overflow: 'hidden' } }, frame);
    modal(label, h('div', {}, h('div', { class: 'row', style: { marginBottom: '8px' } }, h('a', { class: 'btn btn-sm', href: url, target: '_blank', rel: 'noopener' }, icon('external-link'), 'Buka di tab baru'), h('button', { class: 'btn btn-sm', onclick: () => (frame.src = url) }, icon('refresh-cw'), 'Reload')), box));
    document.querySelector('.modal')?.style.setProperty('max-width', '1000px');
  }

  // ---------- agent ----------
  let agentCtl = null; let taskId = null; const toolEls = new Map(); let ocText = null;
  const ev = (cls, ic, title, body, extra) => { const e = h('div', { class: `ev ${cls}` }, h('div', { class: 'eh' }, icon(ic), h('b', { class: 'grow' }, title), extra || null), body ? (typeof body === 'string' ? h('pre', {}, body) : body) : null); act.append(e); icons(e); act.scrollTop = act.scrollHeight; return e; };
  function drawPipeline(roles) { pipeline.innerHTML = ''; for (const r of roles) pipeline.append(h('div', { class: 'pipe', 'data-role': r }, icon(ROLE_ICON[r] || 'circle'), ROLE_LABEL[r] || r)); icons(pipeline); }
  function argsText(tool, a) { if (!a) return ''; if (tool === 'run_command' || tool === 'start_preview') return '$ ' + a.command; if (a.path) return a.path + (a.content ? `  (${a.content.length} chars)` : ''); return JSON.stringify(a).slice(0, 400); }
  function completedCard(s) {
    const card = h('div', { class: 'done-card' }, h('h4', {}, s.status === 'completed' ? 'PROJECT COMPLETED' : s.status === 'cancelled' ? 'TASK DIHENTIKAN' : 'TASK SELESAI DENGAN MASALAH'),
      h('div', { class: 'kv' }, h('span', { class: 'muted' }, 'Project'), h('b', {}, s.projectName), h('span', { class: 'muted' }, 'File dibuat'), h('span', {}, String(s.filesCreated)), h('span', { class: 'muted' }, 'File diubah'), h('span', {}, String(s.filesModified)),
        h('span', { class: 'muted' }, 'File dihapus'), h('span', {}, String(s.filesDeleted || 0)), h('span', { class: 'muted' }, 'Error'), h('span', {}, String(s.errors)), h('span', { class: 'muted' }, 'Testing'), h('span', {}, h('span', { class: `badge ${s.testStatus === 'passed' ? 'ok' : s.testStatus === 'failed' ? 'err' : ''}` }, s.testStatus)),
        h('span', { class: 'muted' }, 'Model'), h('span', { class: 'mono tiny' }, s.model || '-'), s.version ? h('span', { class: 'muted' }, 'Versi') : null, s.version ? h('span', {}, `v${s.version}`) : null),
      s.github ? h('div', { class: 'small', style: { marginTop: '8px' } }, s.github.pushed ? `Auto Push berhasil → ${s.github.repo}@${s.github.branch}` : s.github.error ? `Auto Push dilewati: ${s.github.error}` : `GitHub: ${s.github.repo}@${s.github.branch} (mode ${s.github.mode}, belum di-push)`) : null,
      s.summary ? h('div', { class: 'small', style: { marginTop: '10px', whiteSpace: 'pre-wrap' } }, s.summary.slice(0, 1500)) : null,
      h('pre', {}, (s.tree || []).slice(0, 300).join('\n') || '(kosong)'),
      h('div', { class: 'row' }, h('button', { class: 'btn btn-primary btn-sm', onclick: () => download(s.downloadUrl, `${s.projectName}.zip`).catch(fail) }, icon('download'), 'Download ZIP'),
        h('a', { class: 'btn btn-sm', href: `#/github/${s.projectId}` }, icon('github'), 'Push to GitHub'), h('a', { class: 'btn btn-sm', href: `#/projects/${s.projectId}` }, icon('history'), 'Versions')));
    act.append(card); icons(card); act.scrollTop = act.scrollHeight;
  }
  async function onEvent(e, d) {
    switch (e) {
      case 'project':
        if (pid !== d.id) { pid = d.id; sessionStorage.setItem('depai.lastProject', pid); projects = await get('/api/projects'); fillProj(); history.replaceState(null, '', `#/${mode}/${pid}`); loadTree(); }
        break;
      case 'task': taskId = d.id; if (d.roles) drawPipeline(d.roles.filter((r) => r !== 'orchestrator')); statusTxt.textContent = `Task berjalan · maks ${d.maxIterations || '-'} iterasi`; break;
      case 'model': ev('', 'cpu', `Model: ${d.model}`, null, h('span', { class: 'tiny muted' }, d.reason || '')); break;
      case 'agent': {
        const p = pipeline.querySelector(`[data-role="${d.role}"]`); if (p) p.className = `pipe ${d.status}`;
        if (d.status === 'running') ev('', ROLE_ICON[d.role] || 'bot', `${ROLE_LABEL[d.role] || d.role} agent mulai`, null, d.model ? h('span', { class: 'tiny muted mono' }, d.model) : null);
        else if (d.status === 'failed') ev('err', 'x-circle', `${ROLE_LABEL[d.role] || d.role}: gagal`, d.error);
        else if (d.status === 'completed' && M.multi) ev('ok', 'check-circle-2', `${ROLE_LABEL[d.role] || d.role} selesai`, d.output ? d.output.slice(0, 600) : null);
        break;
      }
      case 'iteration': prog.firstChild.style.width = `${Math.round((d.iteration / d.max) * 100)}%`; statusTxt.textContent = `${ROLE_LABEL[d.role] || d.role || 'agent'} · iterasi ${d.iteration}/${d.max}`; break;
      case 'thought': ev('think', 'sparkles', 'Analisis', d.text.slice(0, 2000)); break;
      case 'tool_call': toolEls.set(d.id, ev('', 'wrench', d.tool, argsText(d.tool, d.args), h('span', { class: 'badge' }, icon('loader', 'spin'), d.permission || d.status || 'running'))); break;
      case 'tool_result': {
        const el = toolEls.get(d.id); const b = el?.querySelector('.badge');
        if (el) { el.classList.add(d.ok ? 'ok' : 'err'); b.className = `badge ${d.ok ? 'ok' : 'err'}`; b.textContent = d.ok ? 'ok' : 'error'; if (d.summary) el.append(h('div', { class: 'tiny muted', style: { marginTop: '4px' } }, d.summary)); }
        break;
      }
      case 'terminal': tw(`$ ${d.command}\n`, 'c'); if (d.stdout) tw(d.stdout); if (d.stderr) tw(d.stderr, 'e'); tw(`\n[exit ${d.exitCode} · ${d.durationMs}ms · agent]\n`, 's');
        ev(d.exitCode === 0 ? 'ok' : 'err', 'terminal', `exit ${d.exitCode}: ${d.command}`, ((d.stdout || '') + (d.stderr || '')).slice(-1500)); break;
      case 'fs_changed': (d.created || []).concat(d.modified || []).forEach((p) => changed.add(p)); loadTree(); reloadOpenFiles(); break;
      case 'approval_required': {
        const box = ev('approval', 'shield-alert', `Persetujuan diperlukan: ${d.tool}`, h('div', {}, h('pre', {}, argsText(d.tool, d.args)), h('div', { class: 'tiny', style: { margin: '6px 0' } }, 'Alasan: ' + (d.reasons || []).join(', ')),
          h('div', { class: 'row' }, h('button', { class: 'btn btn-primary btn-sm', onclick: () => decide(d.id, true, box) }, icon('check'), 'Approve'), h('button', { class: 'btn btn-danger btn-sm', onclick: () => decide(d.id, false, box) }, icon('x'), 'Reject'))));
        statusTxt.textContent = 'Menunggu persetujuanmu…'; break;
      }
      case 'preview': ev('ok', 'play', 'Preview berjalan', null, h('button', { class: 'btn btn-sm', onclick: () => showPreview(d.url, 'Preview') }, 'Buka')); break;
      case 'log': ev(d.level === 'warn' ? 'warn' : '', d.level === 'warn' ? 'alert-triangle' : 'info', d.text); break;
      case 'opencode_text': if (!ocText) ocText = ev('think', 'square-terminal', 'OpenCode', ''); ocText.querySelector('pre').textContent = d.text; break;
      case 'opencode_status': statusTxt.textContent = `OpenCode: ${d?.type || JSON.stringify(d)}`; break;
      case 'opencode_permission': {
        if (!d.id) break;
        const box = ev('approval', 'shield-alert', `OpenCode meminta izin: ${d.permission || d.type || ''}`, h('div', {}, h('pre', {}, (d.patterns || []).join('\n') || JSON.stringify(d.metadata || {}).slice(0, 400)),
          h('div', { class: 'row' }, ...['once', 'always', 'reject'].map((r) => h('button', { class: `btn btn-sm ${r === 'reject' ? 'btn-danger' : r === 'once' ? 'btn-primary' : ''}`, onclick: async () => { try { await post(`/api/opencode/permission/${encodeURIComponent(d.id)}`, { reply: r, projectId: pid }); box.querySelector('.row').replaceWith(h('div', { class: 'tiny muted' }, `Dijawab: ${r}`)); } catch (e) { fail(e); } } }, r === 'once' ? 'Izinkan sekali' : r === 'always' ? 'Selalu izinkan' : 'Tolak')))));
        break;
      }
      case 'done': prog.firstChild.style.width = '100%'; statusTxt.textContent = d.status; completedCard(d); loadTree(); reloadOpenFiles(); break;
      case 'error': ev('err', 'x-octagon', d.cancelled ? 'Dihentikan' : 'Error', d.message); statusTxt.textContent = d.cancelled ? 'Dihentikan' : 'Gagal'; break;
      default: break;
    }
  }
  async function decide(id, approve, box) {
    try { await post(`/api/agent/tool-calls/${id}/decision`, { approve }); box.querySelector('.row')?.replaceWith(h('div', { class: `badge ${approve ? 'ok' : 'err'}` }, approve ? 'Disetujui' : 'Ditolak')); statusTxt.textContent = 'Berjalan…'; } catch (e) { fail(e); }
  }
  async function runAgent() {
    const text = promptTa.value.trim(); if (!text || agentCtl) return;
    act.querySelectorAll('.done-card').forEach((x) => x.remove());
    ev('', 'user', 'Instruksi', text); ocText = null; toolEls.clear(); changed.clear();
    const body = { prompt: text, projectId: projSel.value || undefined, mode: M.multi ? 'multi' : mode === 'computer' ? 'computer' : engineSel.value === 'opencode' ? 'opencode' : 'agent', model: modelSel.value };
    agentCtl = new AbortController(); runBtn.hidden = true; stopBtn.hidden = false; promptTa.value = ''; prog.firstChild.style.width = '2%'; statusTxt.textContent = 'Memulai…';
    try { await sse('/api/agent/run', body, onEvent, { signal: agentCtl.signal }); }
    catch (e) { if (e.name !== 'AbortError') { ev('err', 'x-octagon', 'Error', e.message); statusTxt.textContent = 'Gagal'; } }
    finally { agentCtl = null; taskId = null; runBtn.hidden = false; stopBtn.hidden = true; icons(runBtn.parentElement); }
  }
  async function stopAgent() {
    if (taskId) await post(`/api/agent/tasks/${taskId}/cancel`).catch(() => {});
    agentCtl?.abort(); ev('warn', 'square', 'Dihentikan oleh pengguna'); statusTxt.textContent = 'Dihentikan';
  }
  promptTa.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) runAgent(); });

  projSel.addEventListener('change', () => { pid = projSel.value || null; if (pid) sessionStorage.setItem('depai.lastProject', pid); open.clear(); active = null; edBody.hidden = true; edEmpty.hidden = false; drawTabs(); if (!embedded) history.replaceState(null, '', `#/${mode}${pid ? '/' + pid : ''}`); onProject?.(pid); loadTree(); });
  if (pid) sessionStorage.setItem('depai.lastProject', pid);
  // Embedded (chat Files panel): let the host refresh the tree / open files when the agent changes the workspace.
  if (embedded) root.ws = { reload: () => { loadTree(); reloadOpenFiles(); }, open: (p) => openFile(p), markChanged: (paths) => { paths.forEach((p) => changed.add(p)); } };
  await loadTree();
  if (mode === 'terminal') termIn.focus();
  if (M.agent) promptTa.focus();
  const beforeUnload = (e) => { if ([...open.values()].some((f) => f.content !== f.saved)) { e.preventDefault(); e.returnValue = ''; } };
  addEventListener('beforeunload', beforeUnload);
  return () => { agentCtl?.abort(); termCtl?.abort(); removeEventListener('beforeunload', beforeUnload); };
}
