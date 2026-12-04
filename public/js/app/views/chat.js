/* One chat for every mode (like Perplexity): pick Chat · Web Research · Agent · Computer · Multi-Agent · OpenCode
   in the composer. Agent-type modes run the real agent (/api/agent/run, SSE) and stream their work inline in the
   thread; the project's files open in a large workspace panel (tree + editor + sandbox terminal). */
import { get, post, patch, del, sse, api } from '../api.js';
import { h, icon, icons, toast, fail, renderMarkdown, confirmBox, prompt, fmtBytes, modal } from '../ui.js';
import { agentMessage, storedAgentMessage } from './agentflow.js';

const ACCEPT = '.zip,.txt,.js,.ts,.jsx,.tsx,.html,.css,.json,.py,.php,.sql,.md,.csv,.xml,.yaml,.yml,.log,.svg,.png,.jpg,.jpeg,.webp,.gif,.bmp,.avif,.ico,.tif,.tiff,.heic,.heif,image/*';
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif', 'ico', 'tif', 'tiff', 'heic', 'heif']);
const DIRECT_VISION_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const isImageAtt = (a) => !!(a?.isImage || IMAGE_EXT.has(String(a?.extension || '').toLowerCase()));

/** Compress/convert oversized screenshots or non-web formats (BMP/AVIF/HEIC) so uploads stay fast and under Vercel/Groq limits. */
function prepareUploadFile(file) {
  const ext = (file.name.split('.').pop() || '').toLowerCase();
  const isImg = (file.type && file.type.startsWith('image/') && file.type !== 'image/svg+xml') || IMAGE_EXT.has(ext);
  if (!isImg) return Promise.resolve(file);
  if (DIRECT_VISION_MIME.has(file.type) && file.size <= 2.5 * 1024 * 1024) return Promise.resolve(file);
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
        const maxSide = 2048;
        const scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const c = document.createElement('canvas'); c.width = w; c.height = h;
        c.getContext('2d').drawImage(img, 0, 0, w, h);
        c.toBlob((blob) => {
          URL.revokeObjectURL(url);
          if (!blob) return resolve(file);
          const base = (file.name || 'screenshot').replace(/\.[^.]+$/, '') || 'screenshot';
          resolve(new File([blob], `${base}.jpg`, { type: 'image/jpeg' }));
        }, 'image/jpeg', 0.88);
      } catch {
        URL.revokeObjectURL(url);
        resolve(file);
      }
    };
    img.onerror = () => { URL.revokeObjectURL(url); resolve(file); };
    img.src = url;
  });
}
const MODES = {
  chat: { label: 'Chat', icon: 'message-square', desc: 'Tanya jawab, jelaskan & tulis kode', agent: false,
    title: 'Apa yang ingin kamu bangun hari ini?', sub: 'Pilih mode di kolom chat: Chat biasa, riset web, atau biarkan Agent/Computer langsung mengerjakan project.',
    sugg: ['Jelaskan perbedaan REST dan GraphQL dengan contoh kode', 'Review kode ini dan cari bug keamanannya', 'Buatkan skema database untuk aplikasi kasir', 'Tulis regex validasi nomor HP Indonesia'] },
  research: { label: 'Web Research', icon: 'globe', desc: 'Cari info terbaru lengkap dengan sumber', agent: false,
    title: 'Riset web', sub: 'Model dengan Groq browser search mencari informasi terbaru dan menyertakan sumber.',
    sugg: ['Apa versi stabil terbaru Node.js dan fitur utamanya?', 'Bandingkan framework backend Python populer tahun ini', 'Ringkas perubahan terbaru di Next.js', 'Best practice keamanan JWT saat ini'] },
  agent: { label: 'Agent', icon: 'bot', desc: 'Menulis kode, menjalankan test, memperbaiki error', agent: 'agent',
    title: 'AI Coding Agent', sub: 'Agent membuat struktur folder & file, menjalankan test di sandbox, membaca error, memperbaiki, sampai selesai.',
    sugg: ['Buat REST API todo dengan Express lengkap dengan test, lalu jalankan test-nya', 'Buat landing page HTML/CSS/JS responsif untuk kedai kopi', 'Tambahkan validasi input dan error handling di project ini', 'Buat bot Telegram sederhana dengan perintah /start dan /help'] },
  computer: { label: 'Computer', icon: 'monitor', desc: 'Operasikan workspace sandbox: file, terminal, preview', agent: 'computer',
    title: 'Computer Mode', sub: 'AI mengoperasikan workspace sandbox di server (bukan komputer pribadimu): menulis file, menjalankan terminal, membuka preview.',
    sugg: ['Buat project Vite + vanilla JS, install dependency, lalu jalankan preview', 'Periksa struktur project ini dan jalankan semua test', 'Rapikan struktur folder project dan perbarui README', 'Cari dan perbaiki error saat npm start'] },
  multi: { label: 'Multi-Agent', icon: 'network', desc: 'Planner → Coding → Testing → Review → Docs', agent: 'multi',
    title: 'Multi-Agent', sub: 'Planner, Research, Coding, Testing, Debugging, Review dan Documentation bekerja berurutan pada satu project.',
    sugg: ['Rancang dan bangun API kasir sederhana dengan test dan dokumentasi', 'Buat CLI Node.js konversi CSV ke JSON lengkap dengan test', 'Bangun aplikasi catatan dengan Express + halaman HTML', 'Audit keamanan project ini lalu perbaiki temuannya'] },
  opencode: { label: 'OpenCode', icon: 'square-terminal', desc: 'Jalankan lewat server OpenCode resmi (fallback Groq)', agent: 'opencode',
    title: 'OpenCode', sub: 'Task dikirim ke server OpenCode (opencode serve). Jika OpenCode offline, otomatis memakai DEPAI Agent (Groq).',
    sugg: ['Refactor project ini agar memakai struktur folder src/ dan test/', 'Tambahkan endpoint baru beserta test-nya', 'Perbaiki test yang gagal di project ini', 'Tulis README lengkap untuk project ini'] },
};
const MODE_ORDER = ['chat', 'research', 'agent', 'computer', 'multi', 'opencode'];

export async function render(root, { params, query }) {
  let convId = params[0] || null; let controller = null; let taskId = null; let attachments = [];
  let mode = MODES[query.get('mode')] ? query.get('mode') : 'chat';
  let projectId = query.get('project') || null; let projects = [];

  // ---------- layout ----------
  const items = h('div', { class: 'conv-items' });
  const search = h('input', { class: 'input', placeholder: 'Cari percakapan…', style: { height: '34px' } });
  const list = h('div', { class: 'conv-list' }, h('div', { class: 'cl-h' }, search, h('button', { class: 'btn btn-sm btn-icon', title: 'Chat baru', onclick: () => newChat() }, icon('plus'))), items);
  const msgsIn = h('div', { class: 'msgs-in' }); const msgs = h('div', { class: 'msgs' }, msgsIn);
  const ta = h('textarea', { rows: 1, 'aria-label': 'Pesan' });
  const chips = h('div', { class: 'chips' });
  const fileIn = h('input', { type: 'file', multiple: true, accept: ACCEPT, hidden: true });
  const modelSel = h('select', { 'aria-label': 'Model' }, h('option', { value: 'auto' }, 'Auto Model Router'));
  const projSel = h('select', { 'aria-label': 'Project', class: 'proj-sel' });
  const modeBtn = h('button', { type: 'button', class: 'mode-btn', 'aria-haspopup': 'menu', 'aria-expanded': 'false' });
  const modeMenu = h('div', { class: 'mode-menu card', role: 'menu', hidden: true });
  const sendBtn = h('button', { class: 'btn btn-primary btn-sm btn-icon', title: 'Kirim', onclick: () => send() }, icon('arrow-up'));
  const stopBtn = h('button', { class: 'btn btn-sm', hidden: true, onclick: () => stop() }, icon('square'), ' Stop');
  // Agent-type modes need the sandbox execution service; warn up front instead of failing after "send".
  const execNote = h('div', { class: 'exec-note', hidden: true });
  let execStatus = null;
  async function checkExecutor() {
    if (execStatus === null) {
      execStatus = get('/api/me/status').then((s) => s.executor || { ok: false }).catch(() => null);
    }
    const ex = await execStatus;
    const show = !!(MODES[mode].agent && ex && ex.ok === false);
    execNote.hidden = !show;
    if (show) {
      execNote.innerHTML = '';
      execNote.append(icon('alert-triangle'), h('span', {}, h('b', {}, 'Execution Service offline. '),
        'Mode Agent/Computer butuh sandbox untuk membuat file & menjalankan perintah. ',
        h('span', { class: 'muted' }, `(${ex.error || 'tidak dapat dihubungi'}) — set EXECUTOR_URL & EXECUTOR_TOKEN di server.`)));
      icons(execNote);
    }
  }
  const compIn = h('div', { class: 'composer-in' }, execNote, chips, ta, h('div', { class: 'comp-row' },
    h('button', { class: 'btn btn-ghost btn-sm btn-icon', title: 'Lampirkan file atau screenshot (PNG, JPG, WEBP, GIF, ZIP, kode/teks)', onclick: () => fileIn.click() }, icon('paperclip')),
    h('div', { class: 'mode-wrap' }, modeBtn, modeMenu), projSel, modelSel, h('span', { class: 'grow' }), stopBtn, sendBtn), fileIn);
  const composer = h('div', { class: 'composer' }, compIn);
  const filesBtn = h('button', { class: 'btn btn-sm', title: 'Buka file, editor & terminal project', onclick: () => toggleFiles() }, icon('folder-tree'), h('span', { class: 'hide-sm' }, 'File & Editor'));
  const topBar = h('div', { class: 'chat-top' }, h('span', { class: 'grow' }), filesBtn);
  const wsTitle = h('b', { class: 'grow small' }, 'Workspace');
  const wsBody = h('div', { class: 'ws-panel-body' });
  const wsPanel = h('aside', { class: 'ws-panel', hidden: true, 'aria-label': 'Workspace project' },
    h('div', { class: 'ws-panel-h' }, icon('folder-tree'), wsTitle, h('a', { class: 'btn btn-ghost btn-sm', title: 'Buka layar penuh di Code Editor', href: '#/editor' }, icon('maximize-2')),
      h('button', { class: 'btn btn-ghost btn-sm btn-icon', title: 'Tutup', onclick: () => closeFiles() }, icon('x'))), wsBody);
  const wrap = h('div', { class: 'chat' }, list, h('div', { class: 'chat-main' }, topBar, msgs, composer), wsPanel);
  root.append(wrap);

  // ---------- mode picker ----------
  function paintMode() {
    const M = MODES[mode];
    modeBtn.innerHTML = ''; modeBtn.append(icon(M.icon), h('span', {}, M.label), icon('chevron-down', 'chev'));
    modeMenu.innerHTML = '';
    for (const k of MODE_ORDER) {
      const x = MODES[k];
      modeMenu.append(h('button', { type: 'button', role: 'menuitemradio', 'aria-checked': String(k === mode), class: k === mode ? 'on' : '', onclick: () => { setMode(k); closeMenu(); ta.focus(); } },
        icon(x.icon), h('span', { class: 'mm-t' }, h('b', {}, x.label), h('span', { class: 'tiny muted' }, x.desc)), k === mode ? icon('check', 'mm-c') : null));
    }
    projSel.hidden = !M.agent;
    ta.placeholder = M.agent ? 'Jelaskan apa yang harus dikerjakan… (Enter untuk kirim)' : mode === 'research' ? 'Apa yang ingin diriset?' : 'Kirim pesan… (Shift+Enter untuk baris baru)';
    filesBtn.hidden = !M.agent && !projectId; topBar.classList.toggle('empty', filesBtn.hidden);
    icons(modeBtn); icons(modeMenu);
    if (!convId && msgsIn.querySelector('.welcome')) showWelcome();
    checkExecutor();
  }
  function setMode(k) {
    mode = k; paintMode();
    const q = new URLSearchParams(); if (mode !== 'chat') q.set('mode', mode); if (projectId && MODES[mode].agent) q.set('project', projectId);
    history.replaceState(null, '', `#/chat${convId ? '/' + convId : ''}${q.toString() ? '?' + q : ''}`);
  }
  const closeMenu = () => { modeMenu.hidden = true; modeBtn.setAttribute('aria-expanded', 'false'); };
  modeBtn.addEventListener('click', (e) => { e.stopPropagation(); modeMenu.hidden = !modeMenu.hidden; modeBtn.setAttribute('aria-expanded', String(!modeMenu.hidden)); });
  const outside = (e) => { if (!modeMenu.hidden && !modeMenu.contains(e.target) && !modeBtn.contains(e.target)) closeMenu(); };
  document.addEventListener('click', outside);

  // ---------- models & projects ----------
  get('/api/manage/models').then((d) => {
    const models = d.models.filter((m) => m.enabled && m.available !== false);
    const groups = {}; for (const m of models) (groups[m.category] ||= []).push(m);
    for (const [cat, ms] of Object.entries(groups)) modelSel.append(h('optgroup', { label: cat.replace('_', ' ') }, ...ms.map((m) => h('option', { value: m.modelId }, m.name + (m.preview ? ' (preview)' : '')))));
    if (!d.hasKey) toast('Groq API key belum diatur — buka API Management.', 'err');
  }).catch(() => {});
  async function loadProjects() {
    projects = await get('/api/projects').catch(() => []);
    projSel.innerHTML = ''; projSel.append(h('option', { value: '' }, '+ Project baru'));
    for (const p of projects) projSel.append(h('option', { value: p.id }, p.name));
    projSel.value = projects.some((p) => p.id === projectId) ? projectId : '';
  }
  projSel.addEventListener('change', () => { projectId = projSel.value || null; filesBtn.hidden = !MODES[mode].agent && !projectId; if (!wsPanel.hidden) mountWorkspace(); setMode(mode); });

  // ---------- workspace panel ----------
  let wsCleanup = null; let wsFor = null;
  async function mountWorkspace() {
    if (!projectId) { wsBody.innerHTML = ''; wsBody.append(h('div', { class: 'empty' }, icon('folder-plus'), h('div', {}, 'Belum ada project di percakapan ini. Kirim instruksi dalam mode Agent/Computer — project dibuat otomatis — atau pilih project di kolom chat.'))); icons(wsBody); wsFor = null; return; }
    if (wsFor === projectId && wsBody.ws) return;
    try { wsCleanup?.(); } catch {}
    wsBody.innerHTML = ''; wsBody.ws = null; wsFor = projectId;
    wsTitle.textContent = `Workspace · ${projects.find((p) => p.id === projectId)?.name || 'project'}`;
    const ws = await import('./workspace.js');
    wsCleanup = await ws.render(wsBody, { mode: 'editor', params: [projectId], embedded: true, onProject: (id) => { if (id && id !== projectId) { projectId = id; projSel.value = id; wsFor = id; } } });
    icons(wsBody);
  }
  async function openFiles(path) {
    wsPanel.hidden = false; wrap.classList.add('with-ws'); filesBtn.classList.add('on');
    await mountWorkspace();
    if (path && wsBody.ws) wsBody.ws.open(path);
  }
  function closeFiles() { wsPanel.hidden = true; wrap.classList.remove('with-ws'); filesBtn.classList.remove('on'); }
  const toggleFiles = () => (wsPanel.hidden ? openFiles().catch(fail) : closeFiles());

  // ---------- conversation list ----------
  async function loadList() {
    const q = search.value.trim();
    const rows = await get('/api/conversations' + (q ? `?q=${encodeURIComponent(q)}` : ''));
    items.innerHTML = '';
    const mine = rows.filter((c) => c.mode !== 'playground');
    if (!mine.length) items.append(h('div', { class: 'muted small', style: { padding: '12px' } }, 'Belum ada percakapan.'));
    const pinned = mine.filter((c) => c.pinned); const rest = mine.filter((c) => !c.pinned);
    const section = (label) => items.append(h('div', { class: 'conv-sec' }, label));
    const row = (c) => items.append(h('div', { class: `conv ${c.id === convId ? 'on' : ''} ${c.pinned ? 'pinned' : ''}`, onclick: () => { location.hash = `#/chat/${c.id}`; } },
      c.pinned ? icon('pin', 'pin-ic') : c.project_id ? icon('folder-git-2') : null, h('span', { class: 't', title: c.title }, c.title),
      h('span', { class: 'conv-act' },
        h('button', { class: 'btn btn-ghost btn-sm btn-icon', title: c.pinned ? 'Lepas sematan' : 'Sematkan chat', 'aria-label': c.pinned ? 'Lepas sematan' : 'Sematkan chat', onclick: (e) => { e.stopPropagation(); togglePin(c); } }, icon(c.pinned ? 'pin-off' : 'pin')),
        h('button', { class: 'btn btn-ghost btn-sm btn-icon', title: 'Ganti nama', 'aria-label': 'Ganti nama', onclick: (e) => { e.stopPropagation(); renameConv(c); } }, icon('pencil')),
        h('button', { class: 'btn btn-ghost btn-sm btn-icon danger', title: 'Hapus chat', 'aria-label': 'Hapus chat', onclick: (e) => { e.stopPropagation(); deleteConv(c); } }, icon('trash-2')))));
    if (pinned.length) { section('Disematkan'); pinned.forEach(row); if (rest.length) section('Terbaru'); }
    rest.forEach(row);
    icons(items);
  }
  async function togglePin(c) {
    try { await patch(`/api/conversations/${c.id}`, { pinned: !c.pinned }); toast(c.pinned ? 'Sematan dilepas' : 'Chat disematkan', 'ok'); await loadList(); } catch (e) { fail(e); }
  }
  async function renameConv(c) {
    try { const t = await prompt('Ganti nama', 'Judul', c.title); if (t) { await patch(`/api/conversations/${c.id}`, { title: t }); await loadList(); } } catch (e) { fail(e); }
  }
  async function deleteConv(c) {
    if (!(await confirmBox('Hapus chat?', `"${c.title}" akan dihapus dari riwayat. Project yang dibuat agent tetap ada di My Projects.`, 'Hapus', true))) return;
    try { await del(`/api/conversations/${c.id}`); toast('Chat dihapus', 'ok'); if (c.id === convId) location.hash = '#/chat'; else await loadList(); } catch (e) { fail(e); }
  }
  // other parts of the app (mobile drawer) can ask the list to refresh
  const onConvChanged = () => loadList().catch(() => {});
  addEventListener('depai:conversations', onConvChanged);
  let st; search.addEventListener('input', () => { clearTimeout(st); st = setTimeout(() => loadList().catch(fail), 250); });
  function newChat() { const q = mode !== 'chat' ? `?mode=${mode}` : ''; if (convId) location.hash = `#/chat${q}`; else { projectId = null; projSel.value = ''; closeFiles(); showWelcome(); } }

  // ---------- messages ----------
  const scroll = () => { const near = msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 220; if (near) msgs.scrollTop = msgs.scrollHeight; };
  function showWelcome() {
    const M = MODES[mode];
    msgsIn.innerHTML = '';
    msgsIn.append(h('div', { class: 'welcome' }, h('img', { src: '/assets/logo.svg', width: 44, height: 44, alt: '' }), h('h2', {}, M.title), h('p', { class: 'muted' }, M.sub),
      h('div', { class: 'mode-pills' }, ...MODE_ORDER.map((k) => h('button', { class: k === mode ? 'on' : '', onclick: () => setMode(k) }, icon(MODES[k].icon), MODES[k].label))),
      h('div', { class: 'sugg' }, ...M.sugg.map((s) => h('button', { onclick: () => { ta.value = s; ta.focus(); autosize(); } }, s)))));
    icons(msgsIn);
  }
  function userMsg(m) {
    const md = m.metadata?.mode && MODES[m.metadata.mode === 'coding' ? 'agent' : m.metadata.mode];
    const bubble = m.content ? h('div', { class: 'bubble' }, m.content) : null;
    const allAtts = m.attachments || [];
    const imgAtts = allAtts.filter(isImageAtt);
    const fileAtts = allAtts.filter((a) => !isImageAtt(a));
    const imgsEl = imgAtts.length ? h('div', { class: 'msg-imgs' }, ...imgAtts.map((a) => {
      const src = a.previewUrl || a.url || `/api/attachments/${a.id}`;
      return h('img', { class: 'msg-img', src, alt: a.filename || 'Screenshot', title: a.filename || 'Lihat gambar',
        onclick: () => {
          modal(a.filename || 'Gambar', h('img', { src, alt: a.filename || '', style: { maxWidth: '100%', maxHeight: '72vh', display: 'block', margin: '0 auto', borderRadius: '10px' } }), []);
          document.querySelector('.modal')?.style.setProperty('max-width', '900px');
        } });
    })) : null;
    const att = fileAtts.length ? h('div', { class: 'chips', style: { marginTop: '6px' } }, ...fileAtts.map((a) => h('span', { class: 'chip' }, icon(a.extension === 'zip' ? 'file-archive' : 'file'), a.filename))) : null;
    const el = h('div', { class: 'msg user', 'data-id': m.id || '' }, h('div', { class: 'av' }, 'U'), h('div', { class: 'bd' }, md && md.agent ? h('div', { class: 'tiny muted', style: { marginBottom: '4px' } }, icon(md.icon), ' ', md.label) : null, imgsEl, bubble, att,
      h('div', { class: 'meta' }, !md?.agent && m.content ? h('button', { title: 'Edit prompt', onclick: () => editPrompt(m, el) }, icon('pencil'), 'Edit') : null, m.content ? h('button', { onclick: () => navigator.clipboard.writeText(m.content).then(() => toast('Tersalin')) }, icon('copy'), 'Copy') : null)));
    return el;
  }
  function aiMsg(m = {}) {
    const md = h('div', { class: 'md' }); const reasoning = h('div', { class: 'reasoning', hidden: true }); const meta = h('div', { class: 'meta' });
    const el = h('div', { class: 'msg ai', 'data-id': m.id || '' }, h('div', { class: 'av' }, h('img', { src: '/assets/logo.svg', alt: '' })), h('div', { class: 'bd' }, reasoning, md, meta));
    el.set = (text) => renderMarkdown(md, text);
    el.setMeta = (mm) => {
      meta.innerHTML = '';
      if (mm.model) meta.append(h('span', { class: 'badge', title: mm.router_reason || mm.reason || '' }, icon('cpu'), mm.model));
      if (mm.error) meta.append(h('span', { class: 'badge err' }, mm.error));
      if (mm.stopped) meta.append(h('span', { class: 'badge warn' }, 'Dihentikan'));
      if (mm.latency_ms || mm.latencyMs) meta.append(h('span', {}, `${((mm.latency_ms || mm.latencyMs) / 1000).toFixed(1)}s`));
      meta.append(h('button', { onclick: () => navigator.clipboard.writeText(el.raw || '').then(() => toast('Tersalin')) }, icon('copy'), 'Copy'),
        h('button', { title: 'Regenerate', onclick: () => send({ regenerate: true }) }, icon('refresh-cw'), 'Regenerate'));
      icons(meta);
    };
    el.reason = (t) => { reasoning.hidden = false; reasoning.textContent += t; };
    if (m.content !== undefined) { el.raw = m.content; el.set(m.content || ''); el.setMeta({ ...m, error: m.metadata?.error, stopped: m.metadata?.stopped }); }
    return el;
  }
  async function loadConv() {
    if (!convId) { showWelcome(); return; }
    const c = await get(`/api/conversations/${convId}`);
    msgsIn.innerHTML = ''; let lastMode = null;
    for (const m of c.messages) {
      if (m.role === 'user') { lastMode = m.metadata?.mode || null; msgsIn.append(userMsg(m)); }
      else if (m.metadata?.projectCompleted) msgsIn.append(storedAgentMessage({ ...m, metadata: { ...m.metadata, modeLabel: MODES[lastMode]?.label || 'Agent' } }, { onOpenFiles: () => openFiles() }));
      else msgsIn.append(aiMsg(m));
    }
    if (!query.get('project') && c.project_id) projectId = c.project_id;
    if (!query.get('mode')) mode = MODES[lastMode] ? lastMode : c.mode === 'research' ? 'research' : 'chat';
    projSel.value = projects.some((p) => p.id === projectId) ? projectId : '';
    paintMode(); icons(msgsIn); msgs.scrollTop = msgs.scrollHeight;
  }
  async function editPrompt(m, el) {
    const t = await prompt('Edit prompt', 'Pesan', m.content, { textarea: true });
    if (!t) return;
    let n = el; while (n) { const next = n.nextSibling; if (n !== el) n.remove(); n = next; }
    el.replaceWith(userMsg({ ...m, content: t }));
    send({ editMessageId: m.id, content: t });
  }

  // ---------- attachments ----------
  function renderChips() {
    chips.innerHTML = '';
    for (const a of attachments) {
      const thumb = isImageAtt(a)
        ? h('img', { class: 'chip-thumb', src: a.previewUrl || a.url || `/api/attachments/${a.id}`, alt: '' })
        : icon(a.extension === 'zip' ? 'file-archive' : 'file');
      chips.append(h('span', { class: 'chip' }, thumb, `${a.filename} · ${fmtBytes(a.size)}`,
        a.project ? h('span', { class: 'tiny muted' }, `→ project ${a.extraction.extracted} file`) : null,
        h('button', { title: 'Hapus', onclick: () => { attachments = attachments.filter((x) => x !== a); renderChips(); } }, icon('x'))));
    }
    icons(chips);
  }
  async function upload(files) {
    if (!files.length) return;
    const t = h('span', { class: 'chip' }, icon('loader', 'spin'), `Mengunggah ${files.length} file…`); chips.append(t); icons(chips);
    try {
      const prepared = await Promise.all(files.map(prepareUploadFile));
      const fd = new FormData();
      for (const f of prepared) fd.append('files', f, f.name || 'screenshot.png');
      const out = await api('POST', '/api/uploads', fd);
      t.remove();
      out.forEach((a, i) => { if (isImageAtt(a) && prepared[i]) a.previewUrl = URL.createObjectURL(prepared[i]); });
      attachments.push(...out); renderChips();
      for (const a of out) {
        if (a.extraction?.skipped?.length) toast(`${a.filename}: ${a.extraction.skipped.length} entri dilewati (keamanan/format)`);
        if (a.project) { await loadProjects(); projectId = a.project.id; projSel.value = projectId; filesBtn.hidden = false; toast(`ZIP diekstrak ke project "${a.project.name || a.filename}"`, 'ok'); }
      }
    } catch (e) { t.remove(); fail(e); }
  }
  fileIn.addEventListener('change', () => { upload([...fileIn.files]); fileIn.value = ''; });
  ta.addEventListener('paste', (e) => {
    const items = [...(e.clipboardData?.items || [])];
    const files = items.filter((it) => it.kind === 'file').map((it) => it.getAsFile()).filter(Boolean);
    if (!files.length) return;
    if (!e.clipboardData.getData('text/plain')) e.preventDefault();
    upload(files);
  });
  for (const ev of ['dragenter', 'dragover']) compIn.addEventListener(ev, (e) => { e.preventDefault(); compIn.classList.add('drag'); });
  for (const ev of ['dragleave', 'drop']) compIn.addEventListener(ev, (e) => { e.preventDefault(); compIn.classList.remove('drag'); });
  compIn.addEventListener('drop', (e) => upload([...e.dataTransfer.files]));

  // ---------- send ----------
  const autosize = () => { ta.style.height = 'auto'; ta.style.height = Math.min(220, ta.scrollHeight) + 'px'; };
  ta.addEventListener('input', autosize);
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
  const busy = (on) => { sendBtn.hidden = on; stopBtn.hidden = !on; icons(stopBtn); };
  async function ensureConv(title) {
    if (convId) return;
    const c = await post('/api/conversations', { mode: mode === 'research' ? 'research' : 'chat', title: title || 'New Chat' });
    convId = c.id; setMode(mode); msgsIn.innerHTML = '';
  }
  async function send(opts = {}) {
    if (controller) return;
    if (MODES[mode].agent && !opts.regenerate && !opts.editMessageId) return runAgent();
    const content = opts.content ?? ta.value;
    if (!opts.regenerate && !opts.editMessageId && !content.trim() && !attachments.length) return;
    try {
      await ensureConv();
      if (opts.regenerate) { const last = [...msgsIn.querySelectorAll('.msg.ai')].pop(); last?.remove(); }
      else if (!opts.editMessageId) { msgsIn.querySelector('.welcome')?.remove(); msgsIn.append(userMsg({ content, attachments })); }
      const body = { content: opts.editMessageId || !opts.regenerate ? content : undefined, model: modelSel.value, mode: mode === 'research' ? 'research' : 'chat',
        attachmentIds: opts.regenerate || opts.editMessageId ? [] : attachments.map((a) => a.id), regenerate: !!opts.regenerate, editMessageId: opts.editMessageId };
      ta.value = ''; autosize(); attachments = []; renderChips();
      const ai = aiMsg(); msgsIn.append(ai); ai.set('…'); icons(msgsIn); msgs.scrollTop = msgs.scrollHeight;
      controller = new AbortController(); busy(true);
      let text = ''; let meta = {}; let raf = 0;
      const paint = () => { raf = 0; ai.raw = text; ai.set(text || '…'); scroll(); };
      await sse(`/api/conversations/${convId}/stream`, body, (ev, d) => {
        if (ev === 'meta') { meta = { model: d.model, reason: d.reason }; ai.setMeta(meta); }
        else if (ev === 'delta') { text += d.text; if (!raf) raf = requestAnimationFrame(paint); }
        else if (ev === 'reasoning') ai.reason(d.text);
        else if (ev === 'error') { meta.error = d.message; }
        else if (ev === 'done') { meta = { ...meta, latencyMs: d.latencyMs, stopped: d.stopped }; ai.dataset.id = d.messageId; }
      }, { signal: controller.signal });
      paint(); if (!text && meta.error) ai.set(''); if (!text && controller.signal.aborted) meta.stopped = true;
      ai.setMeta(meta);
      loadList().catch(() => {});
    } catch (e) {
      if (e.name !== 'AbortError') { fail(e); const last = [...msgsIn.querySelectorAll('.msg.ai')].pop(); if (last && (last.raw || '') === '') last.setMeta?.({ error: e.message }), last.set?.(''); }
    } finally { controller = null; busy(false); }
  }
  async function runAgent() {
    const zip = attachments.find((a) => a.project);
    if (zip) projectId = zip.project.id;
    const others = attachments.filter((a) => !a.project);
    const text = ta.value.trim() || (others.length ? 'Analisis lampiran/screenshot ini dan kerjakan sesuai isinya.' : '');
    if (!text) return;
    const M = MODES[mode];
    try {
      await ensureConv(text.slice(0, 60));
      msgsIn.querySelector('.welcome')?.remove();
      msgsIn.append(userMsg({ content: text, attachments, metadata: { mode } }));
      ta.value = ''; autosize(); attachments = []; renderChips();
      const live = agentMessage({ modeLabel: M.label, scroll,
        onOpenFile: (p) => openFiles(p).catch(fail), onOpenFiles: () => openFiles().catch(fail),
        onFsChanged: (d) => { if (wsBody.ws && wsFor === projectId) { wsBody.ws.markChanged([...(d.created || []), ...(d.modified || [])]); wsBody.ws.reload(); } },
        onProject: async (p) => { if (projectId !== p.id) { projectId = p.id; await loadProjects(); setMode(mode); } filesBtn.hidden = false; if (!wsPanel.hidden) mountWorkspace(); },
        onTask: (id) => { taskId = id; } });
      msgsIn.append(live.el); icons(live.el); msgs.scrollTop = msgs.scrollHeight;
      controller = new AbortController(); busy(true);
      await sse('/api/agent/run', { prompt: text, projectId: projectId || undefined, conversationId: convId, mode: M.agent, model: modelSel.value, attachmentIds: others.map((a) => a.id) }, live.onEvent, { signal: controller.signal })
        .catch((e) => { if (e.name !== 'AbortError') live.fail(e.message); });
      if (wsBody.ws) wsBody.ws.reload();
      loadList().catch(() => {});
    } catch (e) { fail(e); } finally { controller = null; taskId = null; busy(false); }
  }
  async function stop() {
    if (taskId) await post(`/api/agent/tasks/${taskId}/cancel`).catch(() => {});
    controller?.abort();
  }

  // ---------- init ----------
  const pending = sessionStorage.getItem('depai.pendingPrompt'); if (pending) { ta.value = pending; sessionStorage.removeItem('depai.pendingPrompt'); }
  await loadProjects();
  paintMode();
  await Promise.all([loadList().catch(fail), loadConv().catch(fail)]);
  autosize(); ta.focus();
  return () => { controller?.abort(); removeEventListener('depai:conversations', onConvChanged); document.removeEventListener('click', outside); try { wsCleanup?.(); } catch {} };
}
