import { get, api, download } from '../api.js';
import { h, icon, icons, toast, fail, fmtBytes, empty } from '../ui.js';

export async function render(root) {
  const projects = await get('/api/projects');
  const target = h('select', { class: 'input', style: { maxWidth: '320px' } }, h('option', { value: '' }, 'Buat project baru dari ZIP'), ...projects.map((p) => h('option', { value: p.id }, `Timpa/merge ke: ${p.name}`)));
  const file = h('input', { type: 'file', accept: '.zip', hidden: true, multiple: true });
  const result = h('div', { class: 'col' });
  const drop = h('div', { class: 'card', style: { border: '1.5px dashed var(--line2)', padding: '40px', textAlign: 'center', cursor: 'pointer' }, onclick: () => file.click() },
    icon('file-archive'), h('h3', { style: { margin: '10px 0 4px' } }, 'Tarik & lepas file ZIP di sini'), h('p', { class: 'muted small' }, 'atau klik untuk memilih. Proteksi: ZIP Slip, path traversal, symlink, ZIP bomb (batas ukuran & jumlah entri), file executable dilewati.'));
  async function upload(files) {
    for (const f of files) {
      if (!/\.zip$/i.test(f.name)) { toast(`${f.name} bukan ZIP`, 'err'); continue; }
      const fd = new FormData(); fd.append('files', f); if (target.value) fd.append('projectId', target.value);
      const row = h('div', { class: 'card pad' }, h('div', { class: 'row' }, icon('loader', 'spin'), `Mengunggah & mengekstrak ${f.name} (${fmtBytes(f.size)})…`)); result.prepend(row); icons(row);
      try {
        const [r] = await api('POST', '/api/uploads', fd);
        row.innerHTML = '';
        row.append(h('div', { class: 'row between' }, h('div', {}, h('b', {}, r.filename), h('div', { class: 'muted small' }, `${r.extraction.extracted} file diekstrak · ${fmtBytes(r.extraction.totalBytes)} · ${r.extraction.skipped.length} dilewati`)),
          h('div', { class: 'row' }, h('a', { class: 'btn btn-sm', href: `#/editor/${r.project.id}` }, icon('code-2'), 'Buka'), h('a', { class: 'btn btn-sm', href: `#/agent/${r.project.id}` }, icon('bot'), 'Analisis dengan AI'),
            h('button', { class: 'btn btn-sm', onclick: () => download(`/api/projects/${r.project.id}/export`).catch(fail) }, icon('download'), 'Export'))));
        if (r.extraction.skipped.length) row.append(h('details', { style: { marginTop: '8px' } }, h('summary', { class: 'small muted' }, 'Entri yang dilewati'), h('pre', { class: 'diff' }, r.extraction.skipped.map((s) => `${s.path} — ${s.reason}`).join('\n'))));
        icons(row); toast(`${r.filename} diekstrak`, 'ok');
      } catch (e) { row.innerHTML = ''; row.append(h('div', { class: 'row' }, icon('x-circle'), h('b', {}, f.name), h('span', { class: 'muted small' }, e.message))); icons(row); }
    }
  }
  file.addEventListener('change', () => { upload([...file.files]); file.value = ''; });
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.style.borderColor = 'var(--accent)'; });
  drop.addEventListener('dragleave', () => { drop.style.borderColor = 'var(--line2)'; });
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.style.borderColor = 'var(--line2)'; upload([...e.dataTransfer.files]); });
  const exp = h('div', { class: 'card' }, projects.length ? h('table', { class: 'tbl' }, h('tbody', {}, ...projects.map((p) => h('tr', {}, h('td', {}, h('b', {}, p.name)), h('td', { class: 'muted small' }, `${p.file_count ?? 0} file`),
    h('td', { style: { textAlign: 'right' } }, h('button', { class: 'btn btn-sm', onclick: () => download(`/api/projects/${p.id}/export`, `${p.name}.zip`).then((r) => toast(`${r.name}: ${r.files} file`, 'ok')).catch(fail) }, icon('download'), 'Export ZIP')))))) : empty('folder', 'Belum ada project.'));
  root.append(h('div', { class: 'page' }, h('div', { class: 'page-h' }, h('div', {}, h('h2', {}, 'ZIP Manager'), h('p', { class: 'muted' }, 'Import project dari ZIP dan export project ke ZIP. Export otomatis mengecualikan .env, kunci privat, token, .npmrc, dan node_modules.'))),
    h('div', { class: 'row', style: { marginBottom: '12px' } }, h('label', { class: 'lbl', style: { margin: 0 } }, 'Tujuan:'), target), drop, file, h('div', { style: { marginTop: '14px' } }, result),
    h('h3', { style: { margin: '28px 0 12px' } }, 'Export project'), exp));
  icons(root);
}
