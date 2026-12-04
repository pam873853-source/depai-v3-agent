import { get, post } from '../api.js';
import { h, icon, icons, toast, fail, modal, ago, empty, badge } from '../ui.js';

export async function render(root) {
  const page = h('div', { class: 'page' }); root.append(page);
  const st = await get('/api/opencode/status');
  page.append(h('div', { class: 'page-h' }, h('div', {}, h('h2', {}, 'OpenCode'), h('p', { class: 'muted' }, 'Integrasi resmi via OpenCode Server HTTP API (opencode serve). OpenCode menjalankan agentnya sendiri di direktori workspace project; event di-stream ke UI DEPAI.')),
    h('div', { class: 'row' }, badge(st.available ? `Online v${st.version || ''}` : 'Offline', st.available ? 'ok' : 'err'))));
  if (!st.available) {
    page.append(h('div', { class: 'card pad' }, h('b', {}, 'OpenCode server tidak terjangkau'), h('p', { class: 'muted small' }, `URL: ${st.url || '(OPENCODE_URL belum di-set)'} · ${st.error || ''}`),
      h('p', { class: 'small' }, 'Jalankan di mesin yang sama dengan execution service:'), h('pre', { class: 'diff' }, 'npm i -g opencode-ai\nopencode serve --port 4096 --hostname 127.0.0.1\n# lalu set OPENCODE_URL=http://127.0.0.1:4096 di .env'),
      h('p', { class: 'muted small' }, 'Selama offline, AI Agent otomatis memakai engine DEPAI (Groq).')));
    icons(page); return;
  }
  const provBox = h('div', { class: 'card pad' }, 'Memuat provider…');
  const sessBox = h('div', { class: 'card' });
  page.append(h('div', { class: 'grid g2' }, provBox, h('div', { class: 'card pad col' }, h('b', {}, 'Gunakan OpenCode'),
    h('p', { class: 'muted small' }, 'Buka AI Agent, pilih engine "OpenCode", lalu jalankan instruksi pada project. Permission request OpenCode (edit/bash) akan muncul untuk kamu setujui.'),
    h('div', { class: 'row' }, h('a', { class: 'btn btn-primary', href: '#/agent' }, icon('bot'), 'Buka AI Agent'),
      h('button', { class: 'btn', onclick: async () => { try { await post('/api/opencode/connect-groq'); toast('Groq API key dikirim ke auth store OpenCode', 'ok'); loadProv(); } catch (e) { fail(e); } } }, icon('key-round'), 'Hubungkan Groq ke OpenCode')))),
  h('h3', { style: { margin: '22px 0 10px' } }, 'Riwayat sesi OpenCode'), sessBox);
  icons(page);
  async function loadProv() {
    try {
      const p = await get('/api/opencode/providers');
      provBox.innerHTML = ''; provBox.append(h('b', {}, 'Provider di OpenCode'), h('div', { class: 'col small', style: { marginTop: '8px', maxHeight: '260px', overflow: 'auto' } },
        ...(p.providers.length ? p.providers.map((x) => h('div', {}, h('b', {}, x.name), h('span', { class: 'muted tiny' }, ` · ${x.models.length} model · default: ${p.default?.[x.id] || '-'}`))) : [h('span', { class: 'muted' }, 'Belum ada provider terkonfigurasi.')])));
    } catch (e) { provBox.textContent = e.message; }
  }
  async function loadSess() {
    const rows = await get('/api/opencode/sessions');
    sessBox.innerHTML = '';
    if (!rows.length) { sessBox.append(empty('history', 'Belum ada sesi.')); icons(sessBox); return; }
    sessBox.append(h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' }, h('thead', {}, h('tr', {}, h('th', {}, 'Project'), h('th', {}, 'Model'), h('th', {}, 'Status'), h('th', {}, 'Output'), h('th', {}, 'Waktu'), h('th', {}, ''))),
      h('tbody', {}, ...rows.map((s) => h('tr', {}, h('td', {}, s.project_name || '-'), h('td', { class: 'mono tiny' }, `${s.provider_id || ''}/${s.model_id || ''}`), h('td', {}, badge(s.status)), h('td', { class: 'tiny muted' }, (s.last_output || '').slice(0, 120)), h('td', { class: 'tiny muted' }, ago(s.created_at)),
        h('td', { class: 'row' }, h('button', { class: 'btn btn-sm', onclick: () => showMsgs(s) }, 'Pesan'), h('button', { class: 'btn btn-sm', onclick: () => showDiff(s) }, 'Diff'), s.status === 'busy' ? h('button', { class: 'btn btn-sm btn-danger', onclick: async () => { try { await post(`/api/opencode/sessions/${s.id}/abort`); loadSess(); } catch (e) { fail(e); } } }, 'Abort') : null)))))));
  }
  loadProv(); loadSess().catch(fail);
}
async function showMsgs(s) {
  const body = h('div', { class: 'col', style: { maxHeight: '60vh', overflow: 'auto', minWidth: 'min(640px,80vw)' } }, 'Memuat…'); modal('Pesan sesi OpenCode', body);
  try {
    const msgs = await get(`/api/opencode/sessions/${s.id}/messages`); body.innerHTML = '';
    for (const m of msgs) body.append(h('div', { class: 'card pad' }, h('b', { class: 'tiny' }, m.info?.role || 'message'), ...(m.parts || []).map((p) => p.type === 'text' ? h('div', { class: 'small', style: { whiteSpace: 'pre-wrap' } }, p.text) : p.type === 'tool' ? h('div', { class: 'tiny mono muted' }, `tool ${p.tool}: ${p.state?.status || ''} ${p.state?.title || ''}`) : null)));
    if (!msgs.length) body.textContent = 'Kosong.';
  } catch (e) { body.textContent = e.message; }
}
async function showDiff(s) {
  const body = h('pre', { class: 'diff', style: { maxHeight: '60vh', overflow: 'auto', minWidth: 'min(640px,80vw)' } }, 'Memuat…'); modal('Diff sesi OpenCode', body);
  try { const d = await get(`/api/opencode/sessions/${s.id}/diff`); body.textContent = (Array.isArray(d) ? d : []).map((f) => `${f.file}  +${f.additions ?? 0} −${f.deletions ?? 0}`).join('\n') || 'Tidak ada perubahan.'; } catch (e) { body.textContent = e.message; }
}
