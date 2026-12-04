import { get } from '../api.js';
import { h, icon, icons, badge } from '../ui.js';

const FAQ = [
  ['Bagaimana mulai?', 'Tambahkan Groq API key di API Management, lalu buka AI Agent atau Project Builder. Agent membuat file nyata di workspace sandbox, menjalankan test, memperbaiki error, dan menampilkan kartu PROJECT COMPLETED dengan Download ZIP.'],
  ['Apa itu Computer Mode?', 'Computer Mode menjalankan perintah dan dev server di sandbox terisolasi di server (bubblewrap, tanpa akses ke host / komputer kamu). DEPAI tidak mengendalikan komputer pengguna.'],
  ['Kenapa perintah tertentu ditolak?', 'Terminal hanya menerima perintah dalam allowlist (node, npm, git, python3, ls, cat, dst). Operator shell berbahaya, sudo, dan akses di luar workspace diblokir. Atur izin per tool di Settings → Tools Access.'],
  ['Bagaimana OpenCode terhubung?', 'DEPAI memakai OpenCode Server HTTP API resmi (opencode serve). Pilih engine OpenCode di AI Agent. Jika server OpenCode tidak terjangkau, DEPAI otomatis memakai engine Groq.'],
  ['Apakah token GitHub aman?', 'Token OAuth disimpan terenkripsi di server dan disuntikkan ke git hanya lewat environment sementara. Token tidak pernah dikirim ke browser atau ditulis ke .git/config.'],
  ['Apa yang dikecualikan saat export ZIP?', '.env, kunci privat (*.pem, *.key, id_rsa), .npmrc, node_modules, .git dan folder cache.'],
  ['Upload ZIP aman?', 'Ya: proteksi ZIP Slip, path traversal, symlink, batas ukuran & jumlah entri (ZIP bomb), dan file executable dilewati.'],
];

export async function render(root) {
  const st = await get('/api/me/status').catch(() => null);
  const svc = (n, ok, d) => h('div', { class: 'row between' }, h('span', {}, n), h('span', { class: 'row tiny muted' }, d || '', badge(ok ? 'OK' : 'offline', ok ? 'ok' : 'err')));
  root.append(h('div', { class: 'page' }, h('div', { class: 'page-h' }, h('div', {}, h('h2', {}, 'Help Center'), h('p', { class: 'muted' }, 'Panduan singkat & status layanan.'))),
    st ? h('div', { class: 'card pad col', style: { marginBottom: '16px' } }, h('b', {}, 'Status layanan'), svc('Database', st.database.ok, `${st.database.latencyMs ?? ''} ms`), svc('Execution service', st.executor.ok, st.executor.sandbox), svc('OpenCode', st.opencode.available, st.opencode.version), svc('GitHub OAuth', st.github.configured, ''), svc('Email (Resend)', st.mail.configured, '')) : null,
    h('div', { class: 'col' }, ...FAQ.map(([q, a]) => h('details', { class: 'card pad' }, h('summary', { style: { cursor: 'pointer', fontWeight: 600 } }, q), h('p', { class: 'muted small', style: { marginTop: '8px' } }, a)))),
    h('div', { class: 'row', style: { marginTop: '16px', flexWrap: 'wrap' } }, h('a', { class: 'btn btn-sm', href: 'https://console.groq.com/docs/models', target: '_blank', rel: 'noopener' }, icon('external-link'), 'Groq Models'), h('a', { class: 'btn btn-sm', href: 'https://opencode.ai/docs/server/', target: '_blank', rel: 'noopener' }, icon('external-link'), 'OpenCode Server'), h('a', { class: 'btn btn-sm', href: 'https://neon.tech/docs', target: '_blank', rel: 'noopener' }, icon('external-link'), 'Neon'))));
  icons(root);
}
