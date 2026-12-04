import { get, post, patch, del } from '../api.js';
import { h, icon, icons, toast, fail, confirmBox, toggle, badge, empty, fmtDate, ago } from '../ui.js';

export async function render(root) {
  const page = h('div', { class: 'page' }); root.append(page);
  const tabs = ['API Keys', 'Providers', 'Request Logs', 'Errors', 'Rate Limits']; let cur = 0;
  const bar = h('div', { class: 'tabs' }); const body = h('div', { style: { marginTop: '14px' } });
  const draw = () => { bar.innerHTML = ''; tabs.forEach((t, i) => bar.append(h('button', { class: `tab ${i === cur ? 'on' : ''}`, onclick: () => { cur = i; draw(); } }, t))); body.innerHTML = ''; [keys, providers, (b) => logs(b, false), (b) => logs(b, true), limits][cur](body).catch?.(fail); };
  page.append(h('div', { class: 'page-h' }, h('div', {}, h('h2', {}, 'API Management'), h('p', { class: 'muted' }, 'API key dienkripsi AES-256-GCM di database dan tidak pernah dikirim kembali ke browser — hanya petunjuk 4 karakter terakhir.'))), bar, body);
  draw();
}
async function keys(body) {
  const list = await get('/api/manage/keys');
  const key = h('input', { class: 'input', type: 'password', placeholder: 'gsk_…', autocomplete: 'off' }); const label = h('input', { class: 'input', value: 'default', style: { maxWidth: '160px' } });
  const add = h('button', { class: 'btn btn-primary', onclick: async () => {
    if (!key.value.trim()) return toast('Masukkan API key', 'err');
    add.disabled = true;
    try { const r = await post('/api/manage/keys', { key: key.value.trim(), label: label.value.trim() || 'default' }); key.value = ''; toast(`Key diverifikasi: ${r.verifiedModels} model tersedia`, 'ok'); body.innerHTML = ''; keys(body); } catch (e) { fail(e); } finally { add.disabled = false; }
  } }, icon('plus'), 'Simpan & verifikasi');
  const test = h('button', { class: 'btn', onclick: async () => { try { const r = await post('/api/manage/keys/test'); r.ok ? toast(`OK (${r.source}) · ${r.models} model · ${r.latencyMs} ms`, 'ok') : toast(`Gagal: ${r.error}`, 'err'); } catch (e) { fail(e); } } }, icon('activity'), 'Test koneksi Groq');
  body.append(h('div', { class: 'card pad col' }, h('b', {}, 'Tambah Groq API key'), h('div', { class: 'row', style: { flexWrap: 'wrap' } }, label, key, add, test),
    h('span', { class: 'tiny muted' }, 'Dapatkan key di ', h('a', { href: 'https://console.groq.com/keys', target: '_blank', rel: 'noopener' }, 'console.groq.com/keys'), '. Key diverifikasi langsung ke Groq sebelum disimpan.')),
  h('div', { class: 'card', style: { marginTop: '14px' } }, list.length ? h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' }, h('thead', {}, h('tr', {}, h('th', {}, 'Provider'), h('th', {}, 'Label'), h('th', {}, 'Key'), h('th', {}, 'Aktif'), h('th', {}, 'Terakhir dipakai'), h('th', {}, 'Error terakhir'), h('th', {}, ''))),
    h('tbody', {}, ...list.map((k) => h('tr', {}, h('td', {}, k.provider), h('td', {}, k.label), h('td', { class: 'mono' }, `••••${k.key_hint}`), h('td', {}, toggle(k.is_active, async (v) => { try { await patch(`/api/manage/keys/${k.id}`, { isActive: v }); } catch (e) { fail(e); } })),
      h('td', { class: 'tiny muted' }, k.last_used_at ? ago(k.last_used_at) : '-'), h('td', { class: 'tiny' }, k.last_error || '-'),
      h('td', {}, h('button', { class: 'btn btn-sm btn-danger', onclick: async () => { if (await confirmBox('Hapus API key?', `Key ••••${k.key_hint} akan dicabut permanen.`, 'Hapus', true)) { try { await del(`/api/manage/keys/${k.id}`); body.innerHTML = ''; keys(body); } catch (e) { fail(e); } } } }, icon('trash-2')))))))) : empty('key-round', 'Belum ada API key. Jika server memiliki GROQ_API_KEY sistem, key itu dipakai sebagai fallback.')));
  icons(body);
}
async function providers(body) {
  const [ps, st] = await Promise.all([get('/api/manage/providers'), get('/api/opencode/status')]);
  body.append(h('div', { class: 'grid g2' }, ...ps.map((p) => h('div', { class: 'card pad col' }, h('div', { class: 'row between' }, h('b', {}, p.name), badge(p.is_enabled ? 'enabled' : 'disabled', p.is_enabled ? 'ok' : '')), h('span', { class: 'mono tiny muted' }, p.base_url || '-'))),
    h('div', { class: 'card pad col' }, h('div', { class: 'row between' }, h('b', {}, 'OpenCode Server'), badge(st.available ? `online ${st.version || ''}` : 'offline', st.available ? 'ok' : 'err')), h('span', { class: 'mono tiny muted' }, st.url || 'OPENCODE_URL belum di-set'))));
  icons(body);
}
async function logs(body, errors) {
  const rows = await get(`/api/manage/request-logs${errors ? '?errors=1' : ''}`);
  if (!rows.length) { body.append(h('div', { class: 'card' }, empty('list', errors ? 'Tidak ada error tercatat.' : 'Belum ada request.'))); icons(body); return; }
  body.append(h('div', { class: 'card' }, h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' }, h('thead', {}, h('tr', {}, h('th', {}, 'Waktu'), h('th', {}, 'Endpoint'), h('th', {}, 'Model'), h('th', {}, 'Token in/out'), h('th', {}, 'Tools'), h('th', {}, 'Latensi'), h('th', {}, 'Status'))),
    h('tbody', {}, ...rows.map((r) => h('tr', {}, h('td', { class: 'tiny muted' }, fmtDate(r.created_at)), h('td', {}, r.endpoint), h('td', { class: 'mono tiny' }, r.model), h('td', {}, `${r.prompt_tokens}/${r.completion_tokens}`), h('td', {}, r.tool_calls), h('td', {}, `${r.latency_ms ?? '-'} ms`),
      h('td', {}, r.success ? badge(String(r.status_code || 200), 'ok') : h('span', { title: r.error || '' }, badge(String(r.status_code || 'ERR'), 'err'), h('div', { class: 'tiny muted' }, (r.error || '').slice(0, 120)))))))))));
}
async function limits(body) {
  const l = await get('/api/manage/rate-limits');
  body.append(h('div', { class: 'card' }, h('table', { class: 'tbl' }, h('thead', {}, h('tr', {}, h('th', {}, 'Scope'), h('th', {}, 'Maks request'), h('th', {}, 'Jendela'))),
    h('tbody', {}, ...Object.entries(l).map(([k, v]) => h('tr', {}, h('td', {}, k), h('td', {}, v.max), h('td', {}, `${v.windowMs / 1000} detik`)))))),
  h('p', { class: 'muted small' }, 'Batas ditegakkan di server (per user/IP). Respons 429 menyertakan header Retry-After.'));
}
