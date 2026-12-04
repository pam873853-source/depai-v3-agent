import { get, post, patch, del, setCsrf } from './api.js';
import { h, icon, icons, $, toast, fail, ago, THEME_ICON, confirmBox } from './ui.js';

const NAV = [
  ['WORKSPACE', [['chat', 'New Chat', 'message-square-plus'], ['builder', 'Project Builder', 'blocks'], ['projects', 'My Projects', 'folder-kanban']]],
  ['DEVELOPMENT', [['editor', 'Code Editor', 'code-2'], ['terminal', 'Terminal', 'terminal-square'], ['files', 'File Manager', 'folder-tree'], ['zip', 'ZIP Manager', 'file-archive'], ['github', 'GitHub', 'github'], ['opencode', 'OpenCode', 'square-terminal']]],
  ['AI TOOLS', [['models', 'Model Explorer', 'cpu'], ['playground', 'AI Playground', 'flask-conical']]],
  ['ACCOUNT', [['usage', 'Usage & Analytics', 'bar-chart-3'], ['api', 'API Management', 'key-round'], ['profile', 'Profil', 'user-round'], ['settings', 'Settings', 'settings'], ['help', 'Help Center', 'life-buoy']]],
];
const ADMIN_NAV = ['ADMIN', [['admin', 'Admin Panel', 'shield-check']]];
// Official DEPAI links (open in a new tab).
const COMMUNITY = [['GitHub DEPAI', 'https://github.com/pam873853-source', 'github'], ['Saluran WhatsApp', 'https://whatsapp.com/channel/0029VbEbK4dHgZWWJmXFP52o', 'message-circle']];
const ROUTES = {
  chat: ['./views/chat.js', {}],
  editor: ['./views/workspace.js', { mode: 'editor' }], terminal: ['./views/workspace.js', { mode: 'terminal' }], files: ['./views/workspace.js', { mode: 'files' }],
  builder: ['./views/projects.js', { mode: 'builder' }], projects: ['./views/projects.js', { mode: 'list' }],
  zip: ['./views/zip.js', {}], github: ['./views/github.js', {}], opencode: ['./views/opencode.js', {}], models: ['./views/models.js', {}],
  playground: ['./views/playground.js', {}], usage: ['./views/usage.js', {}], api: ['./views/apimgmt.js', {}], settings: ['./views/settings.js', {}], help: ['./views/help.js', {}],
  profile: ['./views/profile.js', {}], admin: ['./views/admin.js', {}],
};
// Chat modes are picked inside the composer (Chat · Web Research · Agent · Computer · Multi-Agent · OpenCode).
// Old links keep working: #/agent/<projectId> → #/chat?mode=agent&project=<projectId>
const MODE_REDIRECT = { agent: 'agent', computer: 'computer', 'multi-agent': 'multi', research: 'research', documents: 'chat' };
const TITLES = Object.fromEntries([...NAV, ADMIN_NAV].flatMap(([, items]) => items.map(([k, t]) => [k, t])));
export const app = { user: null, status: null };

function buildSidebar() {
  const nav = $('#sbNav'); nav.innerHTML = '';
  for (const [group, items] of app.user?.role === 'admin' ? [...NAV, ADMIN_NAV] : NAV) {
    nav.append(h('div', { class: 'sb-group' }, h('div', { class: 'sb-gt' }, group),
      ...items.map(([k, label, ic]) => h('a', { class: 'sb-link', href: `#/${k}`, 'data-k': k, title: label }, icon(ic), h('span', {}, label)))));
  }
  nav.append(h('div', { class: 'sb-group' }, h('div', { class: 'sb-gt' }, 'KOMUNITAS'),
    ...COMMUNITY.map(([label, url, ic]) => h('a', { class: 'sb-link', href: url, target: '_blank', rel: 'noopener noreferrer', title: label }, icon(ic), h('span', {}, label), icon('arrow-up-right', 'sb-ext')))));
  icons(nav);
}
/** Sidebar user block (name, email, avatar). Re-painted after profile edits via the 'depai:user' event. */
export function paintUser(u) {
  const prevRole = app.user?.role;
  app.user = { ...app.user, ...u };
  if (u.role && u.role !== prevRole) buildSidebar();
  $('#uName').textContent = app.user.name; $('#uEmail').textContent = app.user.email;
  const av = $('#uAvatar'); av.innerHTML = '';
  if (app.user.avatarUrl) av.append(h('img', { src: app.user.avatarUrl, alt: '' })); else av.textContent = (app.user.name || '?').slice(0, 1).toUpperCase();
}
/** Mobile drawer: chat history lives here (no extra buttons above the chat). */
async function loadRecent() {
  let box = $('#sbRecent');
  if (!box) { box = h('div', { class: 'sb-group sb-recent', id: 'sbRecent' }); $('#sbNav').firstElementChild.after(box); }
  box.innerHTML = ''; box.append(h('div', { class: 'sb-gt' }, 'Riwayat chat'));
  try {
    const rows = (await get('/api/conversations')).slice(0, 30);
    if (!rows.length) box.append(h('div', { class: 'tiny muted sb-empty' }, 'Belum ada percakapan.'));
    const changed = () => { dispatchEvent(new Event('depai:conversations')); loadRecent(); };
    for (const c of rows) box.append(h('div', { class: 'sb-rrow' },
      h('a', { class: 'sb-link', href: `#/chat/${c.id}`, title: c.title }, icon(c.pinned ? 'pin' : c.project_id ? 'folder-git-2' : 'message-square'), h('span', {}, c.title || 'Percakapan')),
      h('button', { class: 'sb-ra', title: c.pinned ? 'Lepas sematan' : 'Sematkan', 'aria-label': c.pinned ? 'Lepas sematan' : 'Sematkan', onclick: async () => { try { await patch(`/api/conversations/${c.id}`, { pinned: !c.pinned }); toast(c.pinned ? 'Sematan dilepas' : 'Chat disematkan', 'ok'); changed(); } catch (e) { fail(e); } } }, icon(c.pinned ? 'pin-off' : 'pin')),
      h('button', { class: 'sb-ra danger', title: 'Hapus chat', 'aria-label': 'Hapus chat', onclick: async () => {
        if (!(await confirmBox('Hapus chat?', `"${c.title}" akan dihapus dari riwayat.`, 'Hapus', true))) return;
        try { await del(`/api/conversations/${c.id}`); toast('Chat dihapus', 'ok'); if (location.hash.includes(c.id)) location.hash = '#/chat'; changed(); } catch (e) { fail(e); } } }, icon('trash-2'))));
  } catch { box.append(h('div', { class: 'tiny muted sb-empty' }, 'Riwayat tidak dapat dimuat.')); }
  icons(box);
}
let cleanup = null; let seq = 0;
async function route() {
  const [hashPath, hashQuery = ''] = (location.hash || '#/chat').split('?');
  const [, key = 'chat', ...rest] = hashPath.split('/');
  const params = rest.map(decodeURIComponent);
  if (MODE_REDIRECT[key]) { const q = new URLSearchParams(hashQuery); q.set('mode', MODE_REDIRECT[key]); if (params[0]) q.set('project', params[0]); location.replace(`#/chat?${q}`); return; }
  const r = ROUTES[key] || ROUTES.chat;
  document.querySelectorAll('.sb-link, .bottom-nav a').forEach((a) => a.classList.toggle('active', a.getAttribute('href') === `#/${key}`));
  $('#pageTitle').textContent = key === 'chat' ? 'DEPAI' : TITLES[key] || 'DEPAI';
  document.title = `${TITLES[key] || 'DEPAI'} — DEPAI V3.0`;
  $('#shell').classList.remove('drawer');
  const my = ++seq;
  try { cleanup?.(); } catch {}
  cleanup = null;
  document.querySelectorAll('.modal-bg').forEach((m) => m.remove()); // modals belong to the previous view
  const view = $('#view'); view.innerHTML = ''; view.scrollTop = 0;
  try {
    const mod = await import(r[0]);
    if (my !== seq) return;
    cleanup = (await mod.render(view, { ...r[1], params, key, query: new URLSearchParams(hashQuery) })) || null;
    icons(view);
  } catch (e) { console.error(e); view.append(h('div', { class: 'page' }, h('div', { class: 'card pad' }, h('b', {}, 'Gagal memuat halaman: '), e.message))); }
}

async function refreshStatus() {
  try {
    const s = await get('/api/me/status'); app.status = s;
    const b = $('#sysBadge'); const ok = s.database.ok && s.executor.ok;
    b.className = `badge ${ok ? 'ok' : 'warn'}`;
    b.innerHTML = ''; b.append(h('span', { class: `dot ${ok ? 'ok' : 'warn'}` }), ok ? 'Sistem online' : 'Sebagian layanan offline');
    b.title = `Database: ${s.database.ok ? 'OK' : 'Error'} · Executor: ${s.executor.ok ? s.executor.sandbox : 'offline'} · OpenCode: ${s.opencode.available ? s.opencode.version : 'offline'}`;
  } catch {}
}
async function notifications() {
  const panel = $('#notifPanel');
  if (!panel.hidden) { panel.hidden = true; return; }
  const list = await get('/api/me/notifications').catch(() => []);
  panel.innerHTML = '';
  panel.append(h('div', { class: 'row between', style: { padding: '6px 8px' } }, h('b', {}, 'Notifikasi'), h('button', { class: 'btn btn-ghost btn-sm', onclick: async () => { await post('/api/me/notifications/read-all'); $('#notifDot').hidden = true; panel.hidden = true; } }, 'Tandai dibaca')));
  if (!list.length) panel.append(h('div', { class: 'empty small' }, 'Belum ada notifikasi'));
  for (const n of list) panel.append(h('a', { class: `notif-item ${n.read_at ? '' : 'unread'}`, href: n.link || '#', style: { display: 'block', textDecoration: 'none' } }, h('b', {}, n.title), h('div', { class: 'muted' }, n.body || ''), h('div', { class: 'tiny muted' }, ago(n.created_at))));
  panel.hidden = false;
}

async function boot() {
  let me;
  try { me = await get('/api/auth/me'); } catch { location.href = '/login?next=/app'; return; }
  app.user = me.user; setCsrf(me.csrfToken);
  buildSidebar();
  paintUser(me.user);
  window.DepaiMaintenance?.setRole(me.user.role);
  for (const id of ['#uAvatar', '.u-meta']) { const e = $(id); e.style.cursor = 'pointer'; e.title = 'Atur profil'; e.addEventListener('click', () => { location.hash = '#/profile'; }); }
  $('#logoutBtn').addEventListener('click', async () => { try { await post('/api/auth/logout'); } finally { location.href = '/login'; } });
  const shell = $('#shell');
  if (localStorage.getItem('depai.sb') === 'collapsed') shell.classList.add('collapsed'); // UI preference only, not auth
  $('#sbCollapse').addEventListener('click', () => { shell.classList.toggle('collapsed'); localStorage.setItem('depai.sb', shell.classList.contains('collapsed') ? 'collapsed' : 'open'); });
  $('#sbOpen').addEventListener('click', () => { shell.classList.add('drawer'); loadRecent(); });
  $('#sbBackdrop').addEventListener('click', () => shell.classList.remove('drawer'));
  $('#notifBtn').addEventListener('click', () => notifications().catch(fail));
  document.addEventListener('click', (e) => { const p = $('#notifPanel'); if (!p.hidden && !p.contains(e.target) && !$('#notifBtn').contains(e.target)) p.hidden = true; });
  // Theme: backend user_settings.theme is the source of truth; the topbar button cycles Sistem → Gelap → Terang.
  const T = window.DepaiTheme; const tb = $('#themeBtn');
  const paintTheme = () => { tb.innerHTML = ''; tb.append(icon(THEME_ICON[T.get()])); tb.title = `Tema: ${T.LABELS[T.get()]}`; icons(tb); };
  addEventListener('depai:theme', paintTheme); paintTheme();
  get('/api/settings').then((s) => { if (s.theme && s.theme !== T.get()) T.set(s.theme); }).catch(() => {});
  tb.addEventListener('click', async () => {
    const order = ['system', 'dark', 'light']; const m = order[(order.indexOf(T.get()) + 1) % 3]; T.set(m);
    try { await patch('/api/settings', { theme: m }); toast(`Tema: ${T.LABELS[m]}`, 'ok'); } catch (e) { fail(e); }
  });
  get('/api/me/notifications').then((l) => { $('#notifDot').hidden = !l.some((n) => !n.read_at); }).catch(() => {});
  icons();
  addEventListener('hashchange', route);
  if (!location.hash) history.replaceState(null, '', '#/chat');
  route(); refreshStatus(); setInterval(refreshStatus, 60000);
}
boot();
