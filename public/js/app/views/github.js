import { get, post, patch } from '../api.js';
import { h, icon, icons, toast, fail, modal, confirmBox, prompt, fmtDate, ago, empty, badge } from '../ui.js';

export async function render(root, { params, query }) {
  const st = await get('/api/github/status');
  if (query?.get?.('connected') === '1') toast('GitHub berhasil terhubung', 'ok');
  const oauthErr = query?.get?.('error');
  // Exact URL that must be set as "Authorization callback URL" in the GitHub OAuth App.
  const cbBox = () => h('div', { class: 'cb-url' },
    h('div', { class: 'tiny muted' }, 'Authorization callback URL (isi persis seperti ini di GitHub → Settings → Developer settings → OAuth Apps):'),
    h('div', { class: 'row' }, h('code', { class: 'mono' }, st.callbackUrl),
      h('button', { class: 'btn btn-sm', type: 'button', onclick: () => navigator.clipboard.writeText(st.callbackUrl).then(() => toast('URL disalin', 'ok'), () => toast('Gagal menyalin', 'err')) }, icon('copy'), 'Salin')),
    st.warning ? h('div', { class: 'tiny', style: { color: 'var(--warn)' } }, st.warning + ' Kosongkan GITHUB_CALLBACK_URL atau isi APP_URL dengan domain situsmu, lalu deploy ulang.') : null);
  const page = h('div', { class: 'page' });
  root.append(page);
  const head = h('div', { class: 'page-h' }, h('div', {}, h('h2', {}, 'GitHub'), h('p', { class: 'muted' }, 'OAuth resmi GitHub. Token disimpan terenkripsi (AES-256-GCM) di server dan tidak pernah dikirim ke browser.')));
  page.append(head);
  if (oauthErr) page.append(h('div', { class: 'ag-error', role: 'alert', style: { marginBottom: '12px' } }, icon('x-octagon'), h('div', {}, h('b', {}, 'Gagal menghubungkan GitHub'), h('div', {}, oauthErr))));
  if (!st.configured) {
    page.append(h('div', { class: 'card pad' }, h('div', { class: 'row' }, icon('alert-triangle'), h('b', {}, 'GitHub OAuth belum dikonfigurasi di server')),
      h('p', { class: 'muted small' }, 'Admin perlu membuat GitHub OAuth App lalu mengisi GITHUB_CLIENT_ID dan GITHUB_CLIENT_SECRET di environment server.'), cbBox(),
      h('a', { class: 'btn btn-sm', href: 'https://github.com/settings/developers', target: '_blank', rel: 'noopener' }, 'Buat OAuth App')));
    icons(page); return;
  }
  if (!st.connected) {
    page.append(h('div', { class: 'card pad', style: { textAlign: 'center', padding: '48px' } }, icon('github'), h('h3', {}, 'Hubungkan akun GitHub'), h('p', { class: 'muted small' }, 'Scope: repo, read:user. Kamu bisa memutus koneksi kapan saja.'),
      h('a', { class: 'btn btn-primary', href: '/api/github/connect' }, icon('github'), 'Connect GitHub'), h('div', { style: { textAlign: 'left', marginTop: '24px' } }, cbBox())));
    icons(page); return;
  }
  head.append(h('div', { class: 'row' }, st.account.avatar_url ? h('img', { src: st.account.avatar_url, alt: '', style: { width: '28px', height: '28px', borderRadius: '50%' } }) : null, h('b', {}, '@' + st.account.login),
    h('button', { class: 'btn btn-sm', onclick: async () => { if (await confirmBox('Putuskan GitHub?', 'Token akan dihapus dan semua project kehilangan koneksi repository.', 'Putuskan', true)) { try { await post('/api/github/disconnect'); location.reload(); } catch (e) { fail(e); } } } }, icon('unplug'), 'Disconnect')));
  if (params[0]) return projectPanel(page, params[0]);
  return repoList(page);
}

async function repoList(page) {
  const box = h('div', { class: 'card' });
  const projects = await get('/api/projects');
  const linkable = projects.filter((p) => !p.github_repo);
  page.append(h('div', { class: 'grid g2' },
    h('div', { class: 'card pad' }, h('b', {}, 'Project terhubung'), h('div', { class: 'col', style: { marginTop: '10px' } }, ...(projects.filter((p) => p.github_repo).map((p) => h('a', { class: 'row between', href: `#/github/${p.id}` }, h('span', {}, p.name), h('span', { class: 'muted tiny' }, `${p.github_repo} · ${p.github_branch}`))) || []), projects.some((p) => p.github_repo) ? null : h('span', { class: 'muted small' }, 'Belum ada.'))),
    h('div', { class: 'card pad' }, h('b', {}, 'Hubungkan project yang ada'), h('div', { class: 'col', style: { marginTop: '10px' } }, ...linkable.slice(0, 8).map((p) => h('a', { class: 'row between', href: `#/github/${p.id}` }, h('span', {}, p.name), h('span', { class: 'btn btn-sm' }, 'Hubungkan'))), linkable.length ? null : h('span', { class: 'muted small' }, 'Semua project sudah terhubung.')))),
  h('div', { class: 'row between', style: { margin: '20px 0 10px' } }, h('h3', {}, 'Repositories'), h('button', { class: 'btn btn-sm', onclick: () => load(true) }, icon('refresh-cw'), 'Sinkronkan')), box);
  icons(page);
  async function load(sync) {
    box.innerHTML = ''; box.append(h('div', { class: 'pad muted' }, 'Memuat repository…'));
    try {
      const repos = await get('/api/github/repos' + (sync ? '?sync=1' : ''));
      box.innerHTML = '';
      if (!repos.length) { box.append(empty('github', 'Tidak ada repository.')); icons(box); return; }
      box.append(h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' }, h('tbody', {}, ...repos.map((r) => h('tr', {}, h('td', {}, h('a', { href: r.html_url, target: '_blank', rel: 'noopener' }, h('b', {}, r.full_name))), h('td', {}, badge(r.is_private ? 'private' : 'public')), h('td', { class: 'muted tiny' }, r.default_branch),
        h('td', { style: { textAlign: 'right' } }, h('button', { class: 'btn btn-sm', onclick: () => details(r) }, icon('git-branch'), 'Detail'), ' ', h('button', { class: 'btn btn-sm btn-primary', onclick: () => clone(r) }, icon('download'), 'Clone'))))))));
      icons(box);
    } catch (e) { box.innerHTML = ''; box.append(h('div', { class: 'pad' }, e.message)); }
  }
  load(false);
}

async function details(r) {
  const body = h('div', { class: 'col', style: { minWidth: 'min(560px,80vw)' } }, 'Memuat…');
  modal(r.full_name, body, []);
  try {
    const [branches, commits, pulls] = await Promise.all([get(`/api/github/repos/${r.id}/branches`), get(`/api/github/repos/${r.id}/commits`), get(`/api/github/repos/${r.id}/pulls`)]);
    body.innerHTML = '';
    body.append(h('b', {}, `Branch (${branches.length})`), h('div', { class: 'row', style: { flexWrap: 'wrap' } }, ...branches.map((b) => badge(b.name + (b.protected ? ' (protected)' : '')))),
      h('b', {}, 'Commit terbaru'), h('div', { class: 'col tiny', style: { maxHeight: '200px', overflow: 'auto' } }, ...commits.map((c) => h('a', { href: c.url, target: '_blank', rel: 'noopener' }, `${c.sha.slice(0, 7)} ${c.message.split('\n')[0]} — ${c.author} · ${ago(c.date)}`))),
      h('b', {}, 'Pull Requests'), pulls.length ? h('div', { class: 'col tiny' }, ...pulls.map((p) => h('a', { href: p.url, target: '_blank', rel: 'noopener' }, `#${p.number} [${p.state}] ${p.title} (${p.head} → ${p.base})`))) : h('span', { class: 'muted small' }, 'Tidak ada.'));
  } catch (e) { body.textContent = e.message; }
}

async function clone(r) {
  const branch = h('input', { class: 'input', value: r.default_branch });
  const work = h('input', { class: 'input', placeholder: `mis. depai/fitur-baru (kosong = langsung di ${r.default_branch})` });
  const ok = await modal(`Clone ${r.full_name}`, h('div', { class: 'col' }, h('label', { class: 'lbl' }, 'Branch sumber'), branch, h('label', { class: 'lbl' }, 'Branch kerja (disarankan)'), work), [{ label: 'Clone', primary: true, value: () => true }]);
  if (!ok) return;
  toast('Meng-clone repository…');
  try { const res = await post(`/api/github/repos/${r.id}/clone`, { branch: branch.value.trim() || undefined, workBranch: work.value.trim() || undefined }); toast(`Clone selesai: ${res.name}@${res.branch}`, 'ok'); location.hash = `#/github/${res.projectId}`; } catch (e) { fail(e); }
}

async function projectPanel(page, pid) {
  const p = await get(`/api/projects/${pid}`);
  page.append(h('a', { class: 'muted small', href: '#/github' }, '← Semua repository'));
  if (!p.github) return linkPanel(page, p);
  const statusBox = h('div', { class: 'card pad' }); const diffBox = h('pre', { class: 'diff', style: { maxHeight: '420px', overflow: 'auto' } }); const logBox = h('div', { class: 'col tiny' });
  const mode = h('select', { class: 'input', style: { maxWidth: '220px' } }, ...[['manual', 'Manual (commit & push sendiri)'], ['pull_request', 'Pull Request'], ['auto_push', 'Auto Push setelah agent selesai']].map(([v, l]) => h('option', { value: v }, l)));
  mode.value = p.github.push_mode;
  mode.addEventListener('change', async () => {
    if (mode.value === 'auto_push' && !(await confirmBox('Aktifkan Auto Push?', 'Setelah agent menyelesaikan tugas, perubahan akan di-commit dan di-push otomatis ke branch kerja project ini (tidak pernah ke branch utama).', 'Aktifkan'))) { mode.value = p.github.push_mode; return; }
    try { await patch(`/api/github/projects/${pid}/settings`, { pushMode: mode.value }); p.github.push_mode = mode.value; toast('Mode push disimpan', 'ok'); } catch (e) { fail(e); mode.value = p.github.push_mode; }
  });
  const act = (label, ic, fn, cls = '') => h('button', { class: `btn btn-sm ${cls}`, onclick: async (e) => { const b = e.currentTarget; b.disabled = true; try { await fn(); } catch (er) { fail(er); } finally { b.disabled = false; } } }, icon(ic), label);
  page.append(h('div', { class: 'row between', style: { margin: '10px 0 14px', flexWrap: 'wrap' } },
    h('div', { class: 'row' }, h('h3', {}, p.name), h('a', { href: p.github.html_url, target: '_blank', rel: 'noopener', class: 'badge' }, icon('github'), p.github.full_name), badge(p.github.branch)),
    h('div', { class: 'row', style: { flexWrap: 'wrap' } }, mode,
      act('Branch', 'git-branch', async () => { const n = await prompt('Buat / pindah branch', 'Nama branch', ''); if (n) { await post(`/api/github/projects/${pid}/branch`, { name: n }); toast(`Branch: ${n}`, 'ok'); location.reload(); } }),
      act('Pull', 'arrow-down-to-line', async () => { const r = await post(`/api/github/projects/${pid}/pull`); toast('Pull selesai', 'ok'); refresh(); }),
      act('Commit', 'git-commit-horizontal', async () => { const m = await prompt('Commit', 'Pesan commit', '', { textarea: true }); if (m) { const r = await post(`/api/github/projects/${pid}/commit`, { message: m }); toast(`Commit ${r.sha.slice(0, 7)} · ${r.filesChanged} file`, 'ok'); refresh(); } }),
      act('Push', 'upload-cloud', () => push(pid, refresh), 'btn-primary'),
      act('Pull Request', 'git-pull-request', async () => {
        const t = h('input', { class: 'input', placeholder: 'Judul PR' }); const bd = h('textarea', { class: 'input', rows: 5, placeholder: 'Deskripsi' });
        const ok = await modal(`PR ${p.github.branch} → ${p.github.base_branch}`, h('div', { class: 'col' }, t, bd), [{ label: 'Buat PR', primary: true, value: () => (t.value.trim() ? true : undefined) }]);
        if (ok) { const r = await post(`/api/github/projects/${pid}/pull-request`, { title: t.value.trim(), body: bd.value }); toast(`PR #${r.number} dibuat`, 'ok'); window.open(r.url, '_blank', 'noopener'); }
      }))),
  h('div', { class: 'grid g2' }, statusBox, h('div', { class: 'card pad' }, h('b', {}, 'Riwayat commit lokal'), logBox)), h('div', { class: 'card pad', style: { marginTop: '14px' } }, h('b', {}, 'Diff vs HEAD'), diffBox));
  icons(page);
  async function refresh() {
    try {
      const [s, d, l] = await Promise.all([get(`/api/github/projects/${pid}/status`), get(`/api/github/projects/${pid}/diff`), get(`/api/github/projects/${pid}/log`)]);
      statusBox.innerHTML = ''; statusBox.append(h('b', {}, 'Status'), h('div', { class: 'muted tiny', style: { margin: '6px 0' } }, s.header), s.files.length ? h('div', { class: 'col tiny' }, ...s.files.map((f) => h('div', {}, h('code', {}, f.status.padEnd(2)), ' ', f.path))) : h('span', { class: 'muted small' }, 'Working tree bersih.'));
      diffBox.textContent = d.diff || 'Tidak ada perubahan.';
      logBox.innerHTML = ''; logBox.append(...(l.length ? l.map((c) => h('div', {}, h('code', {}, c.sha.slice(0, 7)), ` ${c.message} — ${c.author} · ${ago(c.date)}`)) : [h('span', { class: 'muted' }, 'Belum ada commit.')]));
    } catch (e) { statusBox.textContent = e.message; }
  }
  refresh();
}

/** Mandatory pre-push summary: target repo/branch + commits + diffstat. */
export async function push(pid, after) {
  const pv = await get(`/api/github/projects/${pid}/push-preview`);
  const allow = h('input', { type: 'checkbox' });
  const body = h('div', { class: 'col' }, h('div', {}, 'Repository: ', h('b', {}, pv.repo)), h('div', {}, 'Branch tujuan: ', h('b', {}, pv.branch), pv.isDefaultBranch ? badge('branch utama', 'warn') : null),
    h('b', {}, `Commit yang akan di-push (${pv.commits.length})`), h('pre', { class: 'diff' }, pv.commits.join('\n') || '(tidak ada commit baru)'), h('b', {}, 'Ringkasan perubahan'), h('pre', { class: 'diff', style: { maxHeight: '200px', overflow: 'auto' } }, pv.stat || '-'),
    pv.isDefaultBranch ? h('label', { class: 'row small' }, allow, 'Saya paham ini push langsung ke branch utama') : null);
  const ok = await modal('Konfirmasi Push ke GitHub', body, [{ label: `Push ke ${pv.branch}`, primary: true, value: () => true }]);
  if (!ok) return;
  await post(`/api/github/projects/${pid}/push`, { confirm: true, branch: pv.branch, allowDefaultBranch: allow.checked });
  toast(`Push ke ${pv.repo}@${pv.branch} berhasil`, 'ok'); after?.();
}

async function linkPanel(page, p) {
  const repos = await get('/api/github/repos').catch(() => []);
  const sel = h('select', { class: 'input' }, ...repos.map((r) => h('option', { value: r.id }, r.full_name)));
  const branch = h('input', { class: 'input', placeholder: 'Branch kerja (kosong = otomatis depai/<tanggal>-<nama>)' });
  const name = h('input', { class: 'input', value: p.name.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').slice(0, 100) });
  const priv = h('input', { type: 'checkbox', checked: true });
  const go = async (payload) => { try { const r = await post(`/api/github/projects/${p.id}/link`, payload); toast(`Terhubung ke ${r.repo}@${r.branch}`, 'ok'); location.reload(); } catch (e) { fail(e); } };
  page.append(h('h3', { style: { margin: '12px 0' } }, `Hubungkan "${p.name}" ke GitHub`), h('div', { class: 'grid g2' },
    h('div', { class: 'card pad col' }, h('b', {}, 'Repository yang ada'), sel, branch, h('button', { class: 'btn btn-primary', disabled: !repos.length, onclick: () => go({ repoId: sel.value, branch: branch.value.trim() || undefined }) }, icon('link'), 'Hubungkan')),
    h('div', { class: 'card pad col' }, h('b', {}, 'Buat repository baru'), name, h('label', { class: 'row small' }, priv, 'Private'), h('button', { class: 'btn btn-primary', onclick: () => go({ createName: name.value.trim(), private: priv.checked }) }, icon('plus'), 'Buat & hubungkan'))));
  icons(page);
}
