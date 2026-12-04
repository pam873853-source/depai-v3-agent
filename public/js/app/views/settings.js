import { get, post, put, patch, del } from '../api.js';
import { h, icon, icons, toast, fail, confirmBox, modal, toggle, badge, fmtDate, ago, themePicker } from '../ui.js';
import { app } from '../main.js';

const SECTIONS = ['General', 'AI', 'Agent', 'Tools Access', 'GitHub', 'Database', 'API', 'Account'];

export async function render(root, { params }) {
  let cur = Math.max(0, SECTIONS.findIndex((s) => s.toLowerCase().replace(' ', '-') === (params[0] || '').toLowerCase()));
  const page = h('div', { class: 'page' }); root.append(page);
  const bar = h('div', { class: 'tabs' }); const body = h('div');
  page.append(h('div', { class: 'page-h' }, h('div', {}, h('h2', {}, 'Settings'), h('p', { class: 'muted' }, 'Semua pengaturan disimpan di database (user_settings / agent_permissions) dan ditegakkan oleh backend.'))), bar, body);
  let s = await get('/api/settings');
  const save = async (patchBody, msg = 'Tersimpan') => { try { s = await patch('/api/settings', patchBody); toast(msg, 'ok'); return true; } catch (e) { fail(e); return false; } };
  const row = (label, desc, ctl) => h('div', { class: 'set-row' }, h('div', {}, h('b', {}, label), desc ? h('div', { class: 'muted small' }, desc) : null), ctl);
  const num = (v, min, max, step = 1) => h('input', { class: 'input', type: 'number', value: v, min, max, step, style: { maxWidth: '140px' } });
  const sel = (v, opts) => { const e = h('select', { class: 'input', style: { maxWidth: '260px' } }, ...opts.map(([k, l]) => h('option', { value: k }, l))); e.value = v; return e; };
  const saveBtn = (fn) => h('div', { class: 'row', style: { justifyContent: 'flex-end', marginTop: '14px' } }, h('button', { class: 'btn btn-primary', onclick: fn }, icon('save'), 'Simpan'));

  const views = {
    async General(b) {
      const lang = sel(s.language, [['id', 'Bahasa Indonesia'], ['en', 'English']]);
      lang.addEventListener('change', () => save({ language: lang.value }));
      const notif = toggle(s.notifications?.agentDone !== false, (v) => save({ notifications: { ...(s.notifications || {}), agentDone: v } }));
      b.append(h('div', { class: 'card pad' }, row('Bahasa default AI', 'Bahasa jawaban default chat ketika bahasa user tidak jelas.', lang),
        row('Tema', 'Sistem mengikuti pengaturan perangkat (gelap/terang otomatis). Disimpan di akun kamu.', themePicker((m) => save({ theme: m }, `Tema: ${window.DepaiTheme.LABELS[m]}`))),
        row('Notifikasi agent selesai', 'Tampilkan notifikasi saat agent task selesai.', notif)));
    },
    async AI(b) {
      const { models } = await get('/api/manage/models');
      const usable = models.filter((m) => m.enabled && m.available !== false);
      const router = toggle(s.auto_model_router !== false, (v) => save({ auto_model_router: v }));
      const def = sel(s.default_model || '', [['', '(tidak ada)'], ...usable.map((m) => [m.modelId, `${m.modelId} (${m.category})`])]);
      def.addEventListener('change', () => save({ default_model: def.value || undefined }));
      const prov = sel(s.default_provider || 'groq', [['groq', 'DEPAI Agent (Groq)'], ['opencode', 'OpenCode']]);
      prov.addEventListener('change', () => save({ default_provider: prov.value }));
      const hist = num(s.context_settings?.maxHistoryMessages ?? 30, 2, 100); const fchars = num(s.context_settings?.maxFileChars ?? 60000, 2000, 400000, 1000);
      b.append(h('div', { class: 'card pad' }, row('Auto Model Router', 'Pilih model otomatis per jenis tugas (coding/reasoning/fast/long context). Jika dimatikan, Default Model dipakai.', router),
        row('Default model', 'Dipakai saat Auto Router mati dan pilihan model = Auto.', def), row('Engine agent default', 'Pilihan awal engine di halaman AI Agent.', prov),
        row('Riwayat percakapan maksimal', 'Jumlah pesan terakhir yang dikirim sebagai konteks.', hist), row('Maks karakter per file/lampiran', 'Batas isi file yang dimasukkan ke konteks.', fchars),
        saveBtn(() => save({ context_settings: { maxHistoryMessages: Number(hist.value), maxFileChars: Number(fchars.value) } }))));
    },
    async Agent(b) {
      const it = num(s.agent_behavior?.maxIterations ?? 15, 1, 50); const tp = num(s.agent_behavior?.temperature ?? 0.3, 0, 1.5, 0.1);
      const fix = toggle(s.agent_behavior?.autoFix !== false, () => {});
      const comp = toggle(s.computer_mode !== false, (v) => save({ computer_mode: v }));
      const net = toggle(!!s.network_access, (v) => save({ network_access: v }, v ? 'Network access diaktifkan (tetap minta persetujuan)' : 'Network access dimatikan'));
      const to = num(s.execution_limits?.timeoutMs ?? 120000, 5000, 900000, 1000); const mem = num(s.execution_limits?.memoryMb ?? 1024, 256, 4096, 64); const cpu = num(s.execution_limits?.cpuSeconds ?? 120, 5, 900);
      b.append(h('div', { class: 'card pad' }, row('Max iterations', 'Batas iterasi loop agent (server membatasi maksimum).', it), row('Temperature', 'Kreativitas model saat agent bekerja.', tp), row('Auto fix', 'Agent memperbaiki error dan menjalankan ulang test.', fix),
        row('Computer Mode', 'Izinkan mode Computer (eksekusi di sandbox server, bukan komputer kamu).', comp), row('Network access sandbox', 'Akses internet dari sandbox (npm install, git clone).', net),
        row('Timeout perintah (ms)', '', to), row('Memori (MB)', '', mem), row('CPU (detik)', '', cpu),
        saveBtn(() => save({ agent_behavior: { maxIterations: Number(it.value), temperature: Number(tp.value), autoFix: fix.querySelector('input')?.checked ?? true }, execution_limits: { timeoutMs: Number(to.value), memoryMb: Number(mem.value), cpuSeconds: Number(cpu.value) } }))),
      h('p', { class: 'muted small' }, 'Atur izin per tool di tab Tools Access.'));
    },
    async 'Tools Access'(b) {
      const perms = await get('/api/settings/permissions');
      const tbl = h('tbody');
      for (const p of Object.values(perms)) {
        const upd = async (patchBody) => { try { Object.assign(p, await put(`/api/settings/permissions/${p.key}`, patchBody)); toast(`${p.label} diperbarui`, 'ok'); } catch (e) { fail(e); } };
        const lvl = sel(p.level, [['auto', 'Auto'], ['ask', 'Approval required'], ['disabled', 'Disabled']]); lvl.style.maxWidth = '170px'; lvl.addEventListener('change', () => upd({ level: lvl.value }));
        const ws = sel(p.workspaceAccess, [['project', 'Project'], ['read_only', 'Read only'], ['none', 'None']]); ws.style.maxWidth = '130px'; ws.addEventListener('change', () => upd({ workspaceAccess: ws.value }));
        const to = h('input', { class: 'input', type: 'number', value: p.timeoutMs, min: 1000, max: 900000, step: 1000, style: { width: '110px' } }); to.addEventListener('change', () => upd({ timeoutMs: Number(to.value) }));
        tbl.append(h('tr', {}, h('td', {}, h('b', {}, p.label), h('div', { class: 'tiny muted' }, p.description)), h('td', {}, toggle(p.enabled, (v) => upd({ enabled: v }))), h('td', {}, lvl), h('td', {}, to), h('td', {}, ws), h('td', {}, toggle(p.networkAccess, (v) => upd({ networkAccess: v })))));
      }
      b.append(h('div', { class: 'card' }, h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' }, h('thead', {}, h('tr', {}, h('th', {}, 'Tool'), h('th', {}, 'Enabled'), h('th', {}, 'Permission level'), h('th', {}, 'Timeout (ms)'), h('th', {}, 'Workspace access'), h('th', {}, 'Network'))), tbl))),
        h('p', { class: 'muted small' }, 'Tool registry di backend memeriksa izin ini sebelum setiap eksekusi; "Approval required" memunculkan dialog persetujuan di Activity panel agent.'));
    },
    async GitHub(b) {
      const st = await get('/api/github/status');
      const mode = sel(s.github_push_mode || 'manual', [['manual', 'Manual'], ['pull_request', 'Pull Request'], ['auto_push', 'Auto Push']]);
      mode.addEventListener('change', async () => {
        if (mode.value === 'auto_push') { if (!(await confirmBox('Aktifkan Auto Push sebagai default?', 'Mode default untuk koneksi baru. Auto Push tetap tidak pernah push ke branch utama.', 'Aktifkan'))) { mode.value = s.github_push_mode; return; } if (!(await save({ github_push_mode: 'auto_push', confirmAutoPush: true }))) mode.value = s.github_push_mode; }
        else save({ github_push_mode: mode.value });
      });
      const author = h('input', { class: 'input', value: s.commit_settings?.authorName || 'DEPAI Agent', style: { maxWidth: '260px' } }); const prefix = h('input', { class: 'input', value: s.commit_settings?.messagePrefix || '', style: { maxWidth: '160px' } });
      const bpre = h('input', { class: 'input', value: s.branch_settings?.prefix ?? 'depai/', style: { maxWidth: '160px' } }); const prot = toggle(s.branch_settings?.protectDefault !== false, () => {});
      b.append(h('div', { class: 'card pad' }, row('Akun', st.configured ? (st.connected ? `Terhubung sebagai @${st.account.login}` : 'Belum terhubung') : 'OAuth belum dikonfigurasi server', h('a', { class: 'btn btn-sm', href: '#/github' }, icon('github'), 'Kelola')),
        row('Push mode default', 'Auto Push hanya aktif setelah kamu mengaktifkannya secara eksplisit.', mode), row('Nama author commit', '', author), row('Prefix pesan commit', 'mis. "[depai] "', prefix), row('Prefix branch', '', bpre), row('Lindungi branch utama', 'Blokir push langsung ke default branch kecuali dikonfirmasi.', prot),
        saveBtn(() => save({ commit_settings: { authorName: author.value, messagePrefix: prefix.value }, branch_settings: { prefix: bpre.value, protectDefault: prot.querySelector('input')?.checked ?? true } }))));
    },
    async Database(b) {
      const st = await get('/api/me/status');
      const ok = (v) => badge(v ? 'OK' : 'Error', v ? 'ok' : 'err');
      b.append(h('div', { class: 'card pad' }, row('PostgreSQL', st.database.isNeon ? 'Neon PostgreSQL' : 'PostgreSQL (bukan Neon)', ok(st.database.ok)), row('Latensi', '', h('span', {}, `${st.database.latencyMs ?? '-'} ms`)), row('Ukuran database', '', h('span', {}, st.database.db_size || '-')),
        row('Execution service', `${st.executor.url || ''} · sandbox: ${st.executor.sandbox || '-'}`, ok(st.executor.ok)), row('OpenCode', st.opencode.url || '-', badge(st.opencode.available ? 'online' : 'offline', st.opencode.available ? 'ok' : 'err')),
        row('Email (Resend)', 'Dipakai untuk reset password. Set RESEND_API_KEY dan MAIL_FROM di server.', badge(st.mail.configured ? 'configured' : 'belum dikonfigurasi', st.mail.configured ? 'ok' : 'warn')), row('Groq system key', 'Fallback jika user belum menambahkan key.', badge(st.groqSystemKey ? 'ada' : 'tidak ada'))));
    },
    async API(b) {
      b.append(h('div', { class: 'card pad' }, row('API keys & logs', 'Kelola Groq API key, provider, request logs, error logs, rate limit.', h('a', { class: 'btn btn-sm', href: '#/api' }, icon('key-round'), 'Buka API Management'))));
    },
    async Account(b) {
      const name = h('input', { class: 'input', value: app.user?.name || '', style: { maxWidth: '260px' } });
      const avatar = h('input', { class: 'input', value: app.user?.avatarUrl || '', placeholder: 'https://…', style: { maxWidth: '320px' } });
      const cp = h('input', { class: 'input', type: 'password', placeholder: 'Password saat ini', autocomplete: 'current-password' }); const np = h('input', { class: 'input', type: 'password', placeholder: 'Password baru (min 8, huruf & angka)', autocomplete: 'new-password' });
      const sessBox = h('tbody');
      const loadSess = async () => { const ss = await get('/api/auth/sessions'); sessBox.innerHTML = ''; for (const x of ss) sessBox.append(h('tr', {}, h('td', { class: 'tiny' }, (x.user_agent || '').slice(0, 80)), h('td', { class: 'tiny muted' }, x.ip_address || '-'), h('td', { class: 'tiny muted' }, ago(x.last_seen_at)), h('td', {}, x.current ? badge('sesi ini', 'ok') : h('button', { class: 'btn btn-sm', onclick: async () => { await del(`/api/auth/sessions/${x.id}`).catch(fail); loadSess(); } }, 'Cabut')))); };
      const audits = await get('/api/me/audit-logs');
      b.append(h('div', { class: 'card pad' }, h('b', {}, 'Profil'), row('Email', '', h('span', {}, app.user?.email)), row('Role', '', badge(app.user?.role || 'user')), row('Nama', '', name), row('Avatar URL', '', avatar),
        saveBtn(async () => { try { const r = await patch('/api/auth/profile', { name: name.value.trim() || undefined, avatarUrl: avatar.value.trim() || undefined }); app.user = r.user; document.getElementById('uName').textContent = r.user.name; toast('Profil disimpan', 'ok'); } catch (e) { fail(e); } })),
      h('div', { class: 'card pad', style: { marginTop: '14px' } }, h('b', {}, 'Ganti password'), h('div', { class: 'row', style: { marginTop: '10px', flexWrap: 'wrap' } }, cp, np, h('button', { class: 'btn', onclick: async () => { try { await post('/api/auth/change-password', { currentPassword: cp.value, newPassword: np.value }); cp.value = np.value = ''; toast('Password diganti. Sesi lain telah dicabut.', 'ok'); loadSess(); } catch (e) { fail(e); } } }, 'Ganti'))),
      h('div', { class: 'card', style: { marginTop: '14px' } }, h('div', { class: 'pad' }, h('b', {}, 'Sesi aktif')), h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' }, sessBox))),
      h('div', { class: 'card', style: { marginTop: '14px' } }, h('div', { class: 'pad' }, h('b', {}, 'Audit log')), h('div', { class: 'tbl-wrap', style: { maxHeight: '300px', overflow: 'auto' } }, h('table', { class: 'tbl' }, h('tbody', {}, ...audits.map((a) => h('tr', {}, h('td', { class: 'tiny muted' }, fmtDate(a.created_at)), h('td', { class: 'mono tiny' }, a.action), h('td', { class: 'tiny muted' }, a.ip_address || ''))))))),
      h('div', { class: 'card pad', style: { marginTop: '14px', borderColor: 'var(--err-line)' } }, h('b', {}, 'Hapus akun'), h('p', { class: 'muted small' }, 'Akun dinonaktifkan dan semua sesi dicabut.'), h('button', { class: 'btn btn-danger', onclick: async () => {
        const pw = h('input', { class: 'input', type: 'password', placeholder: 'Password' });
        const ok = await modal('Hapus akun', h('div', {}, h('p', { class: 'muted small' }, 'Masukkan password untuk konfirmasi.'), pw), [{ label: 'Hapus akun', danger: true, value: () => pw.value || undefined }]);
        if (ok) { try { await del('/api/auth/account', { password: pw.value }); location.href = '/'; } catch (e) { fail(e); } }
      } }, icon('trash-2'), 'Hapus akun')));
      loadSess().catch(fail);
    },
  };
  const draw = async () => {
    bar.innerHTML = ''; SECTIONS.forEach((t, i) => bar.append(h('button', { class: `tab ${i === cur ? 'on' : ''}`, onclick: () => { cur = i; draw(); } }, t)));
    body.innerHTML = ''; try { await views[SECTIONS[cur]](body); } catch (e) { body.append(h('div', { class: 'card pad' }, e.message)); } icons(body);
  };
  draw();
}
