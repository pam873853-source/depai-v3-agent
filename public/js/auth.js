const $ = (id) => document.getElementById(id);
const path = location.pathname;
const qs = new URLSearchParams(location.search);
const MODES = {
  '/login': { title: 'Masuk', sub: 'Selamat datang kembali di DEPAI.', btn: 'Masuk', show: ['fEmail', 'fPass'], links: '<a href="/forgot-password">Lupa password?</a><a href="/register">Buat akun</a>' },
  '/register': { title: 'Buat akun', sub: 'Gratis. Pengguna pertama otomatis menjadi admin.', btn: 'Daftar', show: ['fName', 'fEmail', 'fPass', 'fPass2'], links: '<span></span><a href="/login">Sudah punya akun? Masuk</a>' },
  '/forgot-password': { title: 'Lupa password', sub: 'Kami akan mengirim tautan reset ke email kamu.', btn: 'Kirim tautan reset', show: ['fEmail'], links: '<a href="/login">Kembali ke login</a><span></span>' },
  '/reset-password': { title: 'Reset password', sub: 'Masukkan password baru (minimal 8 karakter).', btn: 'Simpan password baru', show: ['fPass', 'fPass2'], links: '<a href="/login">Kembali ke login</a><span></span>' },
};
const m = MODES[path] || MODES['/login'];
document.title = `${m.title} — DEPAI V3.0`;
$('title').textContent = m.title; $('subtitle').textContent = m.sub; $('submit').textContent = m.btn; $('links').innerHTML = m.links;
for (const f of ['fName', 'fEmail', 'fPass', 'fPass2']) $(f).hidden = !m.show.includes(f);
if (path !== '/login') $('password').autocomplete = 'new-password';
else { $('email').type = 'text'; $('email').autocomplete = 'username'; document.querySelector('label[for=email]').textContent = 'Email atau username'; }
window.lucide?.createIcons();
$('togglePw').addEventListener('click', () => { const p = $('password'); p.type = p.type === 'password' ? 'text' : 'password'; });

function alert(msg, kind = 'err') { const a = $('alert'); a.textContent = msg; a.className = `alert show ${kind}`; }
async function post(url, body) {
  const r = await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || `Gagal (${r.status})`);
  return d;
}
const safeNext = () => { const n = qs.get('next') || '/app'; return n.startsWith('/') && !n.startsWith('//') ? n : '/app'; };

$('form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = $('email').value.trim(); const password = $('password').value; const name = $('name').value.trim();
  if (m.show.includes('fEmail') && path !== '/login' && !/^\S+@\S+\.\S+$/.test(email)) return alert('Email tidak valid');
  if (path === '/login' && !email) return alert('Isi email atau username');
  if (m.show.includes('fPass') && password.length < 8) return alert('Password minimal 8 karakter');
  if (m.show.includes('fPass2') && password !== $('password2').value) return alert('Konfirmasi password tidak sama');
  if (path === '/register' && !name) return alert('Nama wajib diisi');
  const btn = $('submit'); btn.disabled = true; const label = btn.textContent; btn.textContent = 'Memproses…';
  try {
    if (path === '/register') { await post('/api/auth/register', { name, email, password }); location.href = '/app'; }
    else if (path === '/forgot-password') { const d = await post('/api/auth/forgot-password', { email }); alert(d.message, 'ok'); }
    else if (path === '/reset-password') {
      const token = qs.get('token'); if (!token) throw new Error('Token reset tidak ditemukan di URL');
      await post('/api/auth/reset-password', { token, password }); alert('Password berhasil diubah. Mengalihkan ke login…', 'ok'); setTimeout(() => (location.href = '/login'), 1200);
    } else { await post('/api/auth/login', { email, password }); location.href = safeNext(); }
  } catch (err) { alert(err.message); } finally { btn.disabled = false; btn.textContent = label; }
});
