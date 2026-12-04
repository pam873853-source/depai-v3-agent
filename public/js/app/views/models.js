import { get, post, patch, del } from '../api.js';
import { h, icon, icons, toast, fail, modal, confirmBox, toggle, badge, empty } from '../ui.js';
const CATS = { general: 'General', coding: 'Coding', reasoning: 'Reasoning', fast: 'Fast', long_context: 'Long Context' };

export async function render(root) {
  const page = h('div', { class: 'page' }); root.append(page);
  const d = await get('/api/manage/models');
  page.append(h('div', { class: 'page-h' }, h('div', {}, h('h2', {}, 'AI Models'), h('p', { class: 'muted' }, 'Model Groq yang dikonfigurasi. Ketersediaan dicek live ke GET /openai/v1/models memakai API key kamu — model yang tidak ada di akunmu tidak dipakai router.')),
    h('div', { class: 'row' }, badge(d.hasKey ? (d.liveChecked ? 'Live check OK' : 'Live check gagal') : 'Belum ada API key', d.liveChecked ? 'ok' : 'warn'))));
  if (!d.hasKey) page.append(h('div', { class: 'card pad', style: { marginBottom: '14px' } }, 'Tambahkan Groq API key di ', h('a', { href: '#/api' }, 'API Management'), ' agar model bisa dipakai dan dicek live.'));
  if (d.liveError) page.append(h('div', { class: 'card pad small', style: { marginBottom: '14px' } }, 'Live check error: ' + d.liveError));
  // Router preview
  const rp = h('input', { class: 'input', placeholder: 'Coba Auto Model Router: ketik prompt, mis. "debug error TypeError di express"' });
  const rmode = h('select', { class: 'input', style: { maxWidth: '150px' } }, ...['chat', 'agent', 'research'].map((m) => h('option', { value: m }, m)));
  const rout = h('div', { class: 'small muted', style: { marginTop: '8px' } });
  const rbtn = h('button', { class: 'btn', onclick: async () => { try { const r = await post('/api/manage/router/preview', { prompt: rp.value || 'halo', mode: rmode.value }); rout.textContent = r.model ? `→ ${r.model} (${r.category}) — ${r.reason}` : r.reason; } catch (e) { fail(e); } } }, icon('route'), 'Preview');
  page.append(h('div', { class: 'card pad', style: { marginBottom: '16px' } }, h('div', { class: 'row' }, rp, rmode, rbtn), rout));
  for (const [cat, label] of Object.entries(CATS)) {
    const ms = d.models.filter((m) => m.category === cat);
    page.append(h('h3', { style: { margin: '18px 0 8px' } }, label, h('span', { class: 'muted small' }, ` (${ms.length})`)));
    if (!ms.length) { page.append(h('div', { class: 'muted small' }, 'Tidak ada model.')); continue; }
    page.append(h('div', { class: 'grid g3' }, ...ms.map((m) => h('div', { class: 'card pad col' },
      h('div', { class: 'row between' }, h('b', { class: 'mono small' }, m.modelId), toggle(m.enabled, async (v) => { try { await patch(`/api/manage/models/${m.id}`, { enabled: v }); toast(`${m.modelId} ${v ? 'aktif' : 'nonaktif'}`, 'ok'); } catch (e) { fail(e); } })),
      h('div', { class: 'muted small' }, m.name), h('div', { class: 'row tiny', style: { flexWrap: 'wrap' } },
        m.available === true ? badge('tersedia', 'ok') : m.available === false ? badge('tidak tersedia di akun', 'err') : badge('belum dicek'), m.preview ? badge('preview', 'warn') : null, m.supportsTools ? badge('tools') : null, m.supportsBrowserSearch ? badge('browser search') : null, m.supportsVision ? badge('vision') : null, m.custom ? badge('custom') : null),
      h('div', { class: 'tiny muted' }, `Context ${Intl.NumberFormat('id-ID').format(m.contextWindow)} · output ${Intl.NumberFormat('id-ID').format(m.maxOutputTokens)} · prioritas ${m.priority}`),
      m.custom ? h('button', { class: 'btn btn-sm', onclick: async () => { if (await confirmBox('Hapus model?', m.modelId, 'Hapus', true)) { try { await del(`/api/manage/models/${m.id}`); location.reload(); } catch (e) { fail(e); } } } }, icon('trash-2'), 'Hapus') : null))));
  }
  if (d.unconfigured?.length) {
    page.append(h('h3', { style: { margin: '24px 0 8px' } }, 'Tersedia di akun Groq kamu, belum dikonfigurasi'), h('div', { class: 'row', style: { flexWrap: 'wrap' } }, ...d.unconfigured.map((id) => h('button', { class: 'btn btn-sm', onclick: () => addModel(id) }, icon('plus'), id))));
  }
  icons(page);
}
async function addModel(id) {
  const cat = h('select', { class: 'input' }, ...Object.entries(CATS).map(([v, l]) => h('option', { value: v }, l)));
  const ctx = h('input', { class: 'input', type: 'number', value: 131072 }); const out = h('input', { class: 'input', type: 'number', value: 8192 });
  const tools = h('input', { type: 'checkbox' });
  const vision = h('input', { type: 'checkbox', checked: /vision|scout|maverick|llava/i.test(id) });
  const ok = await modal(`Tambah ${id}`, h('div', { class: 'col' }, h('label', { class: 'lbl' }, 'Kategori'), cat, h('label', { class: 'lbl' }, 'Context window (lihat docs Groq)'), ctx, h('label', { class: 'lbl' }, 'Max output tokens'), out, h('label', { class: 'row small' }, tools, 'Mendukung tool use'), h('label', { class: 'row small' }, vision, 'Mendukung vision (gambar / screenshot)')), [{ label: 'Tambah', primary: true, value: () => true }]);
  if (!ok) return;
  try { await post('/api/manage/models', { modelId: id, category: cat.value, contextWindow: Number(ctx.value), maxOutputTokens: Number(out.value), supportsTools: tools.checked, supportsVision: vision.checked }); toast('Model ditambahkan', 'ok'); location.reload(); } catch (e) { fail(e); }
}
