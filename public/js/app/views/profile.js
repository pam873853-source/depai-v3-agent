/* Profil pengguna: foto (upload, diperkecil di browser), nama, password. Disimpan lewat /api/auth/profile. */
import { patch, post } from '../api.js';
import { h, icon, icons, toast, fail, badge, fmtDate } from '../ui.js';
import { app, paintUser } from '../main.js';

const MAX_SIDE = 256;
function resizeImage(file) {
  return new Promise((resolve, reject) => {
    if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) return reject(new Error('Pilih gambar PNG, JPEG, WebP atau GIF'));
    if (file.size > 8 * 1024 * 1024) return reject(new Error('Gambar maksimal 8 MB'));
    const url = URL.createObjectURL(file); const img = new Image();
    img.onload = () => {
      const s = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
      const side = Math.round(Math.min(img.width, img.height) * s);
      const c = document.createElement('canvas'); c.width = side; c.height = side;
      // centre-crop to a square
      const sw = Math.min(img.width, img.height); const sx = (img.width - sw) / 2; const sy = (img.height - sw) / 2;
      c.getContext('2d').drawImage(img, sx, sy, sw, sw, 0, 0, side, side);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.86));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Gambar tidak bisa dibaca')); };
    img.src = url;
  });
}

export async function render(root) {
  const u = app.user;
  const page = h('div', { class: 'page', style: { maxWidth: '760px' } }); root.append(page);
  page.append(h('div', { class: 'page-h' }, h('div', {}, h('h2', {}, 'Profil'), h('p', { class: 'muted' }, 'Atur nama dan foto profil yang tampil di sidebar dan riwayat.'))));

  let pending = null; let remove = false;
  const preview = h('div', { class: 'pf-avatar' });
  const paintPreview = () => {
    preview.innerHTML = '';
    const src = remove ? null : pending || app.user.avatarUrl;
    if (src) preview.append(h('img', { src, alt: 'Foto profil' })); else preview.textContent = (name.value || app.user.name || '?').slice(0, 1).toUpperCase();
  };
  const fileIn = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', hidden: true, onchange: async () => {
    const f = fileIn.files[0]; fileIn.value = ''; if (!f) return;
    try { pending = await resizeImage(f); remove = false; paintPreview(); toast('Foto siap — klik Simpan profil', 'ok'); } catch (e) { fail(e); }
  } });
  const name = h('input', { class: 'input', value: u.name || '', maxlength: 120, 'aria-label': 'Nama tampilan', oninput: () => paintPreview() });

  const saveBtn = h('button', { class: 'btn btn-primary', onclick: async () => {
    const body = {};
    const n = name.value.trim();
    if (n.length < 2) return toast('Nama minimal 2 karakter', 'err');
    if (n !== app.user.name) body.name = n;
    if (pending) body.avatarUrl = pending;
    if (remove) body.removeAvatar = true;
    if (!Object.keys(body).length) return toast('Tidak ada perubahan');
    saveBtn.disabled = true;
    try { const r = await patch('/api/auth/profile', body); paintUser(r.user); pending = null; remove = false; paintPreview(); toast('Profil disimpan', 'ok'); } catch (e) { fail(e); } finally { saveBtn.disabled = false; }
  } }, icon('save'), 'Simpan profil');

  page.append(h('div', { class: 'card pad' },
    h('div', { class: 'pf-head' }, preview,
      h('div', { class: 'col', style: { gap: '8px' } },
        h('div', { class: 'row', style: { flexWrap: 'wrap', gap: '8px' } },
          h('button', { class: 'btn btn-sm', onclick: () => fileIn.click() }, icon('upload'), 'Ganti foto'),
          h('button', { class: 'btn btn-sm btn-ghost', onclick: () => { pending = null; remove = true; paintPreview(); } }, icon('trash-2'), 'Hapus foto')),
        h('span', { class: 'tiny muted' }, 'PNG/JPEG/WebP/GIF, otomatis dipotong persegi & diperkecil ke 256 px.'))),
    fileIn,
    h('div', { class: 'pf-grid' },
      h('label', { class: 'lbl' }, 'Nama tampilan'), name,
      h('label', { class: 'lbl' }, 'Email'), h('div', { class: 'mono small' }, u.email),
      h('label', { class: 'lbl' }, 'Role'), h('div', {}, badge(u.role, u.role === 'admin' ? 'ok' : ''))),
    h('div', { class: 'row', style: { justifyContent: 'flex-end', marginTop: '16px' } }, saveBtn)));

  const cp = h('input', { class: 'input', type: 'password', placeholder: 'Password saat ini', autocomplete: 'current-password' });
  const np = h('input', { class: 'input', type: 'password', placeholder: 'Password baru (min 8, huruf & angka)', autocomplete: 'new-password' });
  page.append(h('div', { class: 'card pad', style: { marginTop: '14px' } }, h('b', {}, 'Ganti password'),
    h('div', { class: 'pf-pw' }, cp, np, h('button', { class: 'btn', onclick: async () => {
      try { await post('/api/auth/change-password', { currentPassword: cp.value, newPassword: np.value }); cp.value = np.value = ''; toast('Password diganti. Sesi lain telah dicabut.', 'ok'); } catch (e) { fail(e); }
    } }, 'Ganti password')),
    h('p', { class: 'tiny muted', style: { margin: '10px 0 0' } }, 'Sesi aktif, riwayat aktivitas, dan hapus akun ada di ', h('a', { href: '#/settings/account' }, 'Settings → Account'), '.')));
  paintPreview(); icons(page);
}
