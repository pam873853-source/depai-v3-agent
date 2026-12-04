/* Admin Panel (role=admin): statistik, maintenance real-time, manajemen user. Semua aksi ditegakkan di /api/admin. */
import { get, put, patch } from '../api.js';
import { h, icon, icons, toast, fail, badge, fmtDate, ago, confirmBox, fmtNum } from '../ui.js';
import { app } from '../main.js';

export async function render(root) {
  const page = h('div', { class: 'page' }); root.append(page);
  if (app.user?.role !== 'admin') {
    page.append(h('div', { class: 'card pad' }, h('div', { class: 'row' }, icon('shield-alert'), h('b', {}, 'Khusus admin')), h('p', { class: 'muted small' }, 'Login dengan akun admin untuk membuka halaman ini.')));
    icons(page); return;
  }
  page.append(h('div', { class: 'page-h' }, h('div', {}, h('h2', {}, 'Admin Panel'), h('p', { class: 'muted' }, 'Kelola maintenance dan pengguna. Perubahan langsung berlaku untuk semua pengguna secara real-time.'))));
  const ov = await get('/api/admin/overview');

  // ---------- maintenance ----------
  let m = ov.maintenance;
  const stateBadge = h('span');
  const msg = h('textarea', { class: 'input', rows: 3, maxlength: 500, placeholder: 'Pesan untuk pengguna, mis. "Sedang update server, kembali pukul 15.00 WITA."' }, m.message || '');
  const info = h('div', { class: 'tiny muted' });
  const sw = h('input', { type: 'checkbox', role: 'switch', 'aria-label': 'Mode maintenance' });
  const paint = () => {
    sw.checked = !!m.enabled;
    stateBadge.replaceChildren(badge(m.enabled ? 'MAINTENANCE AKTIF' : 'Normal', m.enabled ? 'warn' : 'ok'));
    info.textContent = m.updatedAt ? `Terakhir diubah ${ago(m.updatedAt)} oleh ${m.updatedBy || '-'} (${fmtDate(m.updatedAt)})` : 'Belum pernah diubah.';
    mCard.classList.toggle('mt-on', !!m.enabled);
  };
  const apply = async (enabled) => {
    if (enabled && !(await confirmBox('Aktifkan maintenance?', 'Semua pengguna non-admin langsung melihat layar maintenance dan tidak bisa memakai aplikasi sampai dimatikan.', 'Aktifkan', true))) { paint(); return; }
    sw.disabled = true;
    try { m = await put('/api/admin/maintenance', { enabled, message: msg.value.trim() }); toast(enabled ? 'Maintenance diaktifkan' : 'Maintenance dimatikan', 'ok'); } catch (e) { fail(e); } finally { sw.disabled = false; paint(); }
  };
  sw.addEventListener('change', () => apply(sw.checked));
  const mCard = h('div', { class: 'card pad adm-mt' },
    h('div', { class: 'row between', style: { flexWrap: 'wrap', gap: '12px' } },
      h('div', { class: 'col', style: { gap: '4px' } }, h('div', { class: 'row', style: { gap: '10px' } }, icon('construction'), h('b', { style: { fontSize: '16px' } }, 'Mode Maintenance'), stateBadge),
        h('span', { class: 'muted small' }, 'Real-time: layar pengguna berubah dalam hitungan detik tanpa reload. Admin tetap bisa masuk.')),
      h('label', { class: 'switch switch-lg' }, sw, h('span'))),
    h('div', { style: { marginTop: '14px' } }, h('label', { class: 'lbl' }, 'Pesan maintenance'), msg),
    h('div', { class: 'row between', style: { marginTop: '10px', flexWrap: 'wrap', gap: '8px' } }, info,
      h('button', { class: 'btn btn-sm', onclick: async () => { try { m = await put('/api/admin/maintenance', { enabled: !!m.enabled, message: msg.value.trim() }); toast('Pesan disimpan', 'ok'); paint(); } catch (e) { fail(e); } } }, icon('save'), 'Simpan pesan')));
  // keep in sync if another admin flips it
  const onLive = (e) => { if (e.detail && e.detail.enabled !== m.enabled) { m = { ...m, ...e.detail }; paint(); } };
  document.addEventListener('depai:maintenance', onLive);

  // ---------- stats ----------
  const s = ov.stats;
  const stat = (label, v, ic) => h('div', { class: 'card pad stat' }, h('div', { class: 'row', style: { gap: '8px', color: 'var(--muted)' } }, icon(ic), h('span', {}, label)), h('b', {}, fmtNum(v)));
  page.append(mCard, h('div', { class: 'adm-stats' },
    stat('Total pengguna', s.users, 'users'), stat('Online (15 menit)', s.online, 'radio'), stat('Baru 7 hari', s.new_users_7d, 'user-plus'),
    stat('Percakapan', s.conversations, 'messages-square'), stat('Project', s.projects, 'folder-kanban'), stat('Agent task 24 jam', s.agent_tasks_24h, 'bot')));

  // ---------- users ----------
  const q = h('input', { class: 'input', placeholder: 'Cari nama atau email…', style: { maxWidth: '280px' } });
  const tb = h('tbody');
  const load = async () => {
    const rows = await get('/api/admin/users' + (q.value.trim() ? `?q=${encodeURIComponent(q.value.trim())}` : ''));
    tb.innerHTML = '';
    if (!rows.length) tb.append(h('tr', {}, h('td', { colspan: 6, class: 'muted small' }, 'Tidak ada pengguna.')));
    for (const u of rows) {
      const self = u.id === app.user.id;
      const role = h('select', { class: 'input input-sm', disabled: self, 'aria-label': 'Role' }, h('option', { value: 'user' }, 'user'), h('option', { value: 'admin' }, 'admin'));
      role.value = u.role;
      role.addEventListener('change', async () => { try { await patch(`/api/admin/users/${u.id}`, { role: role.value }); toast(`Role ${u.name}: ${role.value}`, 'ok'); } catch (e) { fail(e); role.value = u.role; } });
      const susp = u.status === 'suspended';
      tb.append(h('tr', {},
        h('td', {}, h('div', { class: 'row', style: { gap: '8px' } }, h('div', { class: 'avatar', style: { width: '28px', height: '28px' } }, u.avatar_url ? h('img', { src: u.avatar_url, alt: '' }) : (u.name || '?')[0].toUpperCase()),
          h('div', { class: 'col' }, h('b', { class: 'small' }, u.name + (self ? ' (kamu)' : '')), h('span', { class: 'tiny muted' }, u.email)))),
        h('td', {}, role),
        h('td', {}, badge(u.status, susp ? 'err' : 'ok')),
        h('td', { class: 'tiny muted' }, `${u.conversations} chat · ${u.projects} project`),
        h('td', { class: 'tiny muted' }, u.last_login_at ? ago(u.last_login_at) : 'belum pernah'),
        h('td', {}, self ? null : h('button', { class: `btn btn-sm ${susp ? '' : 'btn-danger'}`, onclick: async () => {
          if (!susp && !(await confirmBox(`Suspend ${u.name}?`, 'Semua sesi user ini langsung dicabut dan ia tidak bisa login sampai diaktifkan lagi.', 'Suspend', true))) return;
          try { await patch(`/api/admin/users/${u.id}`, { status: susp ? 'active' : 'suspended' }); toast(susp ? 'User diaktifkan' : 'User di-suspend', 'ok'); load(); } catch (e) { fail(e); }
        } }, susp ? 'Aktifkan' : 'Suspend'))));
    }
    icons(tb);
  };
  let t; q.addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => load().catch(fail), 250); });
  page.append(h('div', { class: 'card', style: { marginTop: '14px' } },
    h('div', { class: 'pad row between', style: { flexWrap: 'wrap', gap: '8px' } }, h('b', {}, 'Pengguna'), q),
    h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' }, h('thead', {}, h('tr', {}, ...['Pengguna', 'Role', 'Status', 'Aktivitas', 'Login terakhir', ''].map((x) => h('th', {}, x)))), tb))));
  paint(); await load(); icons(page);
  return () => document.removeEventListener('depai:maintenance', onLive);
}
