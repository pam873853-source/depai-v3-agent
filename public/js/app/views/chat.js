import { get, post, patch, del, sse, api } from '../api.js';
import { h, icon, icons, toast, fail, renderMarkdown, confirmBox, prompt, fmtBytes } from '../ui.js';

const ACCEPT = '.zip,.txt,.js,.ts,.jsx,.tsx,.html,.css,.json,.py,.php,.sql,.md';
const MODE_INFO = {
  chat: { conv: 'chat', title: 'Apa yang ingin kamu bangun hari ini?', sub: 'Chat dengan Groq multi-model. Lampirkan file atau ZIP lewat ikon paperclip.', sugg: ['Jelaskan perbedaan REST dan GraphQL dengan contoh kode', 'Review kode ini dan cari bug keamanannya', 'Buatkan skema database untuk aplikasi kasir', 'Tulis regex validasi nomor HP Indonesia'] },
  research: { conv: 'research', title: 'Web Research', sub: 'Model dengan Groq browser search mencari informasi terbaru dan menyertakan sumber.', sugg: ['Apa versi stabil terbaru Node.js dan fitur utamanya?', 'Bandingkan framework backend Python populer tahun ini', 'Ringkas perubahan terbaru di Next.js', 'Best practice keamanan JWT saat ini'] },
  documents: { conv: 'chat', title: 'Document Reader', sub: 'Upload dokumen teks/kode (TXT, MD, JSON, SQL, JS, PY, …) atau ZIP, lalu tanyakan isinya.', sugg: ['Ringkas dokumen yang saya lampirkan', 'Buat daftar poin penting dari file ini', 'Jelaskan struktur project ZIP ini', 'Temukan bagian yang berpotensi error'] },
};

export async function render(root, { mode, params }) {
  const info = MODE_INFO[mode];
  let convId = params[0] || null; let controller = null; let attachments = []; let models = [];
  const items = h('div', { class: 'conv-items' });
  const search = h('input', { class: 'input', placeholder: 'Cari percakapan…', style: { height: '34px' } });
  const list = h('div', { class: 'conv-list' }, h('div', { class: 'cl-h' }, search, h('button', { class: 'btn btn-sm btn-icon', title: 'Chat baru', onclick: () => newChat() }, icon('plus'))), items);
  const msgsIn = h('div', { class: 'msgs-in' }); const msgs = h('div', { class: 'msgs' }, msgsIn);
  const ta = h('textarea', { rows: 1, placeholder: mode === 'research' ? 'Apa yang ingin diriset?' : 'Kirim pesan… (Shift+Enter untuk baris baru)', 'aria-label': 'Pesan' });
  const chips = h('div', { class: 'chips' });
  const fileIn = h('input', { type: 'file', multiple: true, accept: ACCEPT, hidden: true });
  const modelSel = h('select', { 'aria-label': 'Model' }, h('option', { value: 'auto' }, 'Auto Model Router'));
  const sendBtn = h('button', { class: 'btn btn-primary btn-sm btn-icon', title: 'Kirim', onclick: () => send() }, icon('arrow-up'));
  const stopBtn = h('button', { class: 'btn btn-sm', hidden: true, onclick: () => controller?.abort() }, icon('square'), ' Stop');
  const compIn = h('div', { class: 'composer-in' }, chips, ta, h('div', { class: 'comp-row' },
    h('button', { class: 'btn btn-ghost btn-sm btn-icon', title: 'Lampirkan file (ZIP, TXT, JS, TS, JSX, TSX, HTML, CSS, JSON, PY, PHP, SQL, MD)', onclick: () => fileIn.click() }, icon('paperclip')),
    modelSel, h('span', { class: 'grow' }), stopBtn, sendBtn), fileIn);
  const composer = h('div', { class: 'composer' }, compIn);
  const mobBar = h('div', { class: 'row mob-only', style: { padding: '8px 12px', borderBottom: '1px solid var(--border)' } }, h('button', { class: 'btn btn-sm', onclick: () => wrap.classList.toggle('show-list') }, icon('history'), ' Riwayat'), h('button', { class: 'btn btn-sm', onclick: () => newChat() }, icon('plus'), ' Baru'));
  const wrap = h('div', { class: 'chat' }, list, h('div', { class: 'chat-main' }, mobBar, msgs, composer));
  root.append(wrap);

  // ---- models ----
  get('/api/manage/models').then((d) => {
    models = d.models.filter((m) => m.enabled && m.available !== false);
    const groups = {};
    for (const m of models) (groups[m.category] ||= []).push(m);
    for (const [cat, ms] of Object.entries(groups)) modelSel.append(h('optgroup', { label: cat.replace('_', ' ') }, ...ms.map((m) => h('option', { value: m.modelId }, m.name + (m.preview ? ' (preview)' : '')))));
    if (!d.hasKey) toast('Groq API key belum diatur — buka API Management.', 'err');
  }).catch(() => {});

  // ---- conversation list ----
  async function loadList() {
    const q = search.value.trim();
    const rows = await get('/api/conversations' + (q ? `?q=${encodeURIComponent(q)}` : ''));
    items.innerHTML = '';
    const mine = rows.filter((c) => c.mode === info.conv);
    if (!mine.length) items.append(h('div', { class: 'muted small', style: { padding: '12px' } }, 'Belum ada percakapan.'));
    for (const c of mine) {
      const row = h('div', { class: `conv ${c.id === convId ? 'on' : ''}`, onclick: () => { location.hash = `#/${mode === 'documents' ? 'documents' : mode}/${c.id}`; } },
        c.pinned ? icon('pin') : null, h('span', { class: 't' }, c.title),
        h('button', { class: 'btn btn-ghost btn-sm btn-icon x', title: 'Opsi', onclick: (e) => { e.stopPropagation(); convMenu(c); } }, icon('more-horizontal')));
      items.append(row);
    }
    icons(items);
  }
  async function convMenu(c) {
    const v = await (await import('../ui.js')).modal(c.title, h('div', { class: 'col' }, h('p', { class: 'muted small' }, 'Kelola percakapan ini.')), [
      { label: c.pinned ? 'Lepas pin' : 'Pin', value: () => 'pin' }, { label: 'Ganti nama', value: () => 'rename' }, { label: 'Hapus', danger: true, value: () => 'delete' }]);
    try {
      if (v === 'pin') await patch(`/api/conversations/${c.id}`, { pinned: !c.pinned });
      if (v === 'rename') { const t = await prompt('Ganti nama', 'Judul', c.title); if (t) await patch(`/api/conversations/${c.id}`, { title: t }); }
      if (v === 'delete' && await confirmBox('Hapus percakapan?', 'Percakapan akan dihapus dari riwayat.', 'Hapus', true)) { await del(`/api/conversations/${c.id}`); if (c.id === convId) location.hash = `#/${mode}`; }
      loadList();
    } catch (e) { fail(e); }
  }
  let st; search.addEventListener('input', () => { clearTimeout(st); st = setTimeout(() => loadList().catch(fail), 250); });
  function newChat() { location.hash = `#/${mode}`; if (!convId) { msgsIn.innerHTML = ''; showWelcome(); } }

  // ---- messages ----
  function showWelcome() {
    msgsIn.innerHTML = '';
    msgsIn.append(h('div', { class: 'welcome' }, h('img', { src: '/assets/logo.svg', width: 44, height: 44, alt: '' }), h('h2', {}, info.title), h('p', { class: 'muted' }, info.sub),
      mode === 'documents' ? h('button', { class: 'btn', style: { marginTop: '10px' }, onclick: () => fileIn.click() }, icon('upload'), ' Upload dokumen') : null,
      h('div', { class: 'sugg' }, ...info.sugg.map((s) => h('button', { onclick: () => { ta.value = s; ta.focus(); autosize(); } }, s)))));
    icons(msgsIn);
  }
  function userMsg(m) {
    const bubble = h('div', { class: 'bubble' }, m.content);
    const att = (m.attachments || []).length ? h('div', { class: 'chips', style: { marginTop: '6px' } }, ...m.attachments.map((a) => h('span', { class: 'chip' }, icon(a.extension === 'zip' ? 'file-archive' : 'file'), a.filename))) : null;
    const el = h('div', { class: 'msg user', 'data-id': m.id }, h('div', { class: 'av' }, 'U'), h('div', { class: 'bd' }, bubble, att,
      h('div', { class: 'meta' }, h('button', { title: 'Edit prompt', onclick: () => editPrompt(m, el) }, icon('pencil'), 'Edit'), h('button', { onclick: () => navigator.clipboard.writeText(m.content).then(() => toast('Tersalin')) }, icon('copy'), 'Copy'))));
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
    if (m.content !== undefined) { el.raw = m.content; el.set(m.content || (m.metadata?.error ? '' : '')); el.setMeta({ ...m, error: m.metadata?.error, stopped: m.metadata?.stopped }); }
    return el;
  }
  async function loadConv() {
    if (!convId) { showWelcome(); return; }
    const c = await get(`/api/conversations/${convId}`);
    msgsIn.innerHTML = '';
    for (const m of c.messages) msgsIn.append(m.role === 'user' ? userMsg(m) : aiMsg(m));
    if (c.current_model && [...modelSel.options].some((o) => o.value === c.current_model)) { /* keep user choice; show current in meta */ }
    icons(msgsIn); msgs.scrollTop = msgs.scrollHeight;
  }
  async function editPrompt(m, el) {
    const t = await prompt('Edit prompt', 'Pesan', m.content, { textarea: true });
    if (!t) return;
    let n = el; while (n) { const next = n.nextSibling; if (n !== el) n.remove(); n = next; }
    el.replaceWith(userMsg({ ...m, content: t }));
    send({ editMessageId: m.id, content: t });
  }

  // ---- attachments ----
  function renderChips() {
    chips.innerHTML = '';
    for (const a of attachments) chips.append(h('span', { class: 'chip' }, icon(a.extension === 'zip' ? 'file-archive' : 'file'), `${a.filename} · ${fmtBytes(a.size)}`,
      a.project ? h('a', { href: `#/editor/${a.project.id}`, class: 'tiny', title: 'Buka project hasil ekstraksi' }, `→ ${a.extraction.extracted} file`) : null,
      h('button', { title: 'Hapus', onclick: () => { attachments = attachments.filter((x) => x !== a); renderChips(); } }, icon('x'))));
    icons(chips);
  }
  async function upload(files) {
    if (!files.length) return;
    const fd = new FormData(); for (const f of files) fd.append('files', f);
    const t = h('span', { class: 'chip' }, icon('loader', 'spin'), `Mengunggah ${files.length} file…`); chips.append(t); icons(chips);
    try {
      const out = await api('POST', '/api/uploads', fd);
      attachments.push(...out); renderChips();
      for (const a of out) if (a.extraction?.skipped?.length) toast(`${a.filename}: ${a.extraction.skipped.length} entri dilewati (keamanan/format)`);
    } catch (e) { t.remove(); fail(e); }
  }
  fileIn.addEventListener('change', () => { upload([...fileIn.files]); fileIn.value = ''; });
  for (const ev of ['dragenter', 'dragover']) compIn.addEventListener(ev, (e) => { e.preventDefault(); compIn.classList.add('drag'); });
  for (const ev of ['dragleave', 'drop']) compIn.addEventListener(ev, (e) => { e.preventDefault(); compIn.classList.remove('drag'); });
  compIn.addEventListener('drop', (e) => upload([...e.dataTransfer.files]));
  root.addEventListener('dragover', (e) => e.preventDefault());
  root.addEventListener('drop', (e) => { if (!compIn.contains(e.target)) { e.preventDefault(); upload([...e.dataTransfer.files]); } });

  // ---- send / stream ----
  const autosize = () => { ta.style.height = 'auto'; ta.style.height = Math.min(220, ta.scrollHeight) + 'px'; };
  ta.addEventListener('input', autosize);
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } });
  async function send(opts = {}) {
    if (controller) return;
    const content = opts.content ?? ta.value;
    if (!opts.regenerate && !opts.editMessageId && !content.trim() && !attachments.length) return;
    try {
      if (!convId) {
        const c = await post('/api/conversations', { mode: info.conv, title: 'New Chat' });
        convId = c.id; history.replaceState(null, '', `#/${mode}/${c.id}`);
        msgsIn.innerHTML = '';
      }
      if (opts.regenerate) { const last = [...msgsIn.querySelectorAll('.msg.ai')].pop(); last?.remove(); }
      else if (!opts.editMessageId) { msgsIn.querySelector('.welcome')?.remove(); msgsIn.append(userMsg({ content, attachments })); }
      const body = { content: opts.editMessageId || !opts.regenerate ? content : undefined, model: modelSel.value, attachmentIds: opts.regenerate || opts.editMessageId ? [] : attachments.map((a) => a.id), regenerate: !!opts.regenerate, editMessageId: opts.editMessageId };
      ta.value = ''; autosize(); attachments = []; renderChips();
      const ai = aiMsg(); msgsIn.append(ai); ai.set('…'); icons(msgsIn); msgs.scrollTop = msgs.scrollHeight;
      controller = new AbortController(); sendBtn.hidden = true; stopBtn.hidden = false; icons(stopBtn);
      let text = ''; let meta = {}; let raf = 0;
      const paint = () => { raf = 0; ai.raw = text; ai.set(text || '…'); const nearBottom = msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 160; if (nearBottom) msgs.scrollTop = msgs.scrollHeight; };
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
    } finally { controller = null; sendBtn.hidden = false; stopBtn.hidden = true; }
  }

  await Promise.all([loadList().catch(fail), loadConv().catch(fail)]);
  return () => controller?.abort();
}
