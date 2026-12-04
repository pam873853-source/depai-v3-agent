import { get, post, del, download } from '../api.js';
import { h, icon, icons, toast, fail, modal, confirmBox, fmtDate, ago, empty, badge } from '../ui.js';

export async function render(root, { mode, params }) {
  if (mode === 'builder') return builder(root);
  if (params[0]) return detail(root, params[0]);
  return list(root);
}

async function builder(root) {
  const tpls = await get('/api/projects/templates');
  let chosen = tpls[0]?.id;
  const name = h('input', { class: 'input', placeholder: 'Nama project', maxlength: 120 });
  const desc = h('input', { class: 'input', placeholder: 'Deskripsi singkat (opsional)', maxlength: 1000 });
  const aiPrompt = h('textarea', { class: 'input', rows: 3, placeholder: 'Opsional: instruksi tambahan untuk AI Agent setelah template dibuat, mis. "Tambahkan halaman login dan test-nya"' });
  const grid = h('div', { class: 'grid g3' });
  const draw = () => { grid.innerHTML = ''; for (const t of tpls) grid.append(h('button', { class: `tpl ${t.id === chosen ? 'on' : ''}`, onclick: () => { chosen = t.id; draw(); } }, icon(t.icon || 'box'), h('h4', {}, t.name), h('div', { class: 'muted small' }, t.description), h('div', { class: 'tiny muted', style: { marginTop: '6px' } }, `${t.files} file`))); icons(grid); };
  draw();
  const create = h('button', { class: 'btn btn-primary', onclick: async () => {
    if (!name.value.trim()) { toast('Nama project wajib diisi', 'err'); name.focus(); return; }
    create.disabled = true;
    try {
      const p = await post('/api/projects', { name: name.value.trim(), description: desc.value.trim() || undefined, template: chosen });
      toast(`Project "${p.name}" dibuat`, 'ok');
      if (aiPrompt.value.trim()) { sessionStorage.setItem('depai.pendingPrompt', aiPrompt.value.trim()); location.hash = `#/agent/${p.id}`; } else location.hash = `#/editor/${p.id}`;
    } catch (e) { fail(e); } finally { create.disabled = false; }
  } }, icon('sparkles'), 'Buat Project');
  root.append(h('div', { class: 'page' },
    h('div', { class: 'page-h' }, h('div', {}, h('h2', {}, 'Project Builder'), h('p', { class: 'muted' }, 'Pilih template siap jalan. File dibuat nyata di workspace sandbox dan tersimpan sebagai versi pertama.'))),
    grid, h('div', { class: 'card pad', style: { marginTop: '16px' } }, h('div', { class: 'grid g2' }, h('div', {}, h('label', { class: 'lbl' }, 'Nama'), name), h('div', {}, h('label', { class: 'lbl' }, 'Deskripsi'), desc)),
      h('div', { style: { marginTop: '12px' } }, h('label', { class: 'lbl' }, 'Lanjutkan dengan AI Agent'), aiPrompt),
      h('div', { class: 'row', style: { marginTop: '14px', justifyContent: 'flex-end' } }, h('a', { class: 'btn', href: '#/zip' }, icon('upload'), 'Atau upload ZIP'), create))));
}

async function list(root) {
  const page = h('div', { class: 'page' });
  const q = h('input', { class: 'input', placeholder: 'Cari project…', style: { maxWidth: '280px' } });
  const grid = h('div', { class: 'grid g3' });
  page.append(h('div', { class: 'page-h' }, h('div', {}, h('h2', {}, 'My Projects'), h('p', { class: 'muted' }, 'Semua project milikmu dari template, ZIP, agent, atau clone GitHub.')), h('div', { class: 'row' }, q, h('a', { class: 'btn btn-primary', href: '#/builder' }, icon('plus'), 'Project baru'))), grid);
  root.append(page);
  let rows = [];
  const draw = () => {
    grid.innerHTML = '';
    const f = rows.filter((p) => p.name.toLowerCase().includes(q.value.toLowerCase()));
    if (!f.length) { grid.style.display = 'block'; grid.append(h('div', { class: 'card' }, empty('folder', rows.length ? 'Tidak ada yang cocok.' : 'Belum ada project.', h('a', { class: 'btn btn-primary', href: '#/builder' }, 'Buat project')))); icons(grid); return; }
    grid.style.display = '';
    for (const p of f) grid.append(h('div', { class: 'card pcard', onclick: () => (location.hash = `#/projects/${p.id}`) },
      h('div', { class: 'row between' }, h('h4', {}, p.name), badge(p.source)), h('div', { class: 'muted small' }, p.description || (p.template ? `Template: ${p.template}` : '—')),
      h('div', { class: 'row tiny muted' }, h('span', {}, `${p.file_count ?? 0} file`), h('span', {}, `v${p.current_version || 0}`), h('span', {}, ago(p.updated_at)), p.github_repo ? h('span', { class: 'badge' }, icon('github'), p.github_repo) : null),
      h('div', { class: 'row', style: { marginTop: '6px' }, onclick: (e) => e.stopPropagation() }, h('a', { class: 'btn btn-sm', href: `#/editor/${p.id}` }, icon('code-2'), 'Editor'), h('a', { class: 'btn btn-sm', href: `#/agent/${p.id}` }, icon('bot'), 'Agent'),
        h('button', { class: 'btn btn-sm btn-icon', title: 'Download ZIP', onclick: () => download(`/api/projects/${p.id}/export`, `${p.name}.zip`).catch(fail) }, icon('download')))));
    icons(grid);
  };
  q.addEventListener('input', draw);
  rows = await get('/api/projects'); draw();
}

async function detail(root, id) {
  const [p, versions] = await Promise.all([get(`/api/projects/${id}`), get(`/api/projects/${id}/versions`)]);
  const page = h('div', { class: 'page' });
  const vt = h('table', { class: 'tbl' }, h('thead', {}, h('tr', {}, h('th', {}, 'Versi'), h('th', {}, 'Pesan'), h('th', {}, 'Oleh'), h('th', {}, 'Perubahan'), h('th', {}, 'Waktu'), h('th', {}, ''))),
    h('tbody', {}, ...versions.map((v) => h('tr', {}, h('td', {}, h('b', {}, `v${v.version}`)), h('td', {}, v.message || '-'), h('td', {}, badge(v.created_by)), h('td', { class: 'tiny' }, `+${v.files_created} ~${v.files_changed} −${v.files_deleted} · ${v.file_count} file`), h('td', { class: 'tiny muted' }, fmtDate(v.created_at)),
      h('td', {}, h('button', { class: 'btn btn-sm', onclick: async () => { if (await confirmBox(`Restore ke v${v.version}?`, 'Isi workspace akan diganti dengan snapshot versi ini. Versi saat ini tetap tersimpan di riwayat.', 'Restore')) { try { const r = await post(`/api/projects/${id}/versions/${v.version}/restore`); toast(`Dipulihkan sebagai v${r.version}`, 'ok'); location.reload(); } catch (e) { fail(e); } } } }, icon('rotate-ccw'), 'Restore'))))));
  page.append(h('div', { class: 'page-h' }, h('div', {}, h('a', { href: '#/projects', class: 'muted small' }, '← My Projects'), h('h2', {}, p.name), h('p', { class: 'muted' }, p.description || '')),
    h('div', { class: 'row' }, h('a', { class: 'btn', href: `#/editor/${id}` }, icon('code-2'), 'Code Editor'), h('a', { class: 'btn', href: `#/computer/${id}` }, icon('monitor'), 'Computer Mode'), h('a', { class: 'btn', href: `#/github/${id}` }, icon('github'), 'GitHub'),
      h('button', { class: 'btn btn-primary', onclick: () => download(`/api/projects/${id}/export`, `${p.name}.zip`).then((r) => toast(`ZIP berisi ${r.files} file`, 'ok')).catch(fail) }, icon('download'), 'Download ZIP'))),
  h('div', { class: 'grid g4' }, stat('File', p.file_count ?? 0), stat('Versi', p.current_version || 0), stat('Sumber', p.source), stat('Diperbarui', ago(p.updated_at))),
  p.github ? h('div', { class: 'card pad', style: { marginTop: '14px' } }, h('div', { class: 'row' }, icon('github'), h('b', {}, p.github.full_name), badge(p.github.branch), h('a', { href: p.github.html_url, target: '_blank', rel: 'noopener', class: 'small muted' }, 'Buka di GitHub'))) : null,
  h('div', { class: 'card', style: { marginTop: '14px' } }, h('div', { class: 'row between pad' }, h('b', {}, 'Riwayat versi'), h('button', { class: 'btn btn-sm', onclick: async () => { try { await post(`/api/projects/${id}/versions`, { message: 'Snapshot manual' }); location.reload(); } catch (e) { fail(e); } } }, icon('camera'), 'Buat snapshot')),
    versions.length ? h('div', { class: 'tbl-wrap' }, vt) : empty('history', 'Belum ada versi.')),
  h('div', { class: 'card pad', style: { marginTop: '14px', borderColor: 'var(--err-line)' } }, h('b', {}, 'Zona berbahaya'), h('p', { class: 'muted small' }, 'Menghapus project akan menghapus workspace di execution service.'),
    h('button', { class: 'btn btn-danger', onclick: async () => {
      const inp = h('input', { class: 'input', placeholder: p.name });
      const ok = await modal('Hapus project', h('div', {}, h('p', { class: 'muted small' }, `Ketik "${p.name}" untuk konfirmasi.`), inp), [{ label: 'Hapus permanen', danger: true, value: () => (inp.value === p.name ? true : (toast('Nama tidak cocok', 'err'), undefined)) }]);
      if (ok) { try { await del(`/api/projects/${id}`, { confirm: p.name }); sessionStorage.removeItem('depai.lastProject'); toast('Project dihapus', 'ok'); location.hash = '#/projects'; } catch (e) { fail(e); } }
    } }, icon('trash-2'), 'Hapus project')));
  root.append(page); icons(page);
}
const stat = (label, v) => h('div', { class: 'card pad stat' }, h('b', {}, String(v)), h('span', {}, label));
