/* DEPAI maintenance (real-time). Listens to /api/system/maintenance/stream (SSE) and reacts immediately:
   - inside the app, non-admin users get a blocking full-screen notice (the API also refuses their requests with 503);
   - admins see a slim banner and keep working;
   - on landing/login pages a non-blocking banner is shown so admins can still sign in. */
(function () {
  var isApp = location.pathname.indexOf('/app') === 0;
  var role = null; var state = { enabled: false, message: '' };
  var css = document.createElement('style');
  css.textContent = '.mt-ov{position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;padding:24px;background:color-mix(in srgb,var(--bg,#0a0a0a) 92%,transparent);backdrop-filter:blur(6px)}'
    + '.mt-card{max-width:460px;width:100%;text-align:center;padding:32px 26px;border:1px solid var(--border,#2a2a2a);border-radius:16px;background:var(--s1,#141414);color:var(--text,#fafafa);box-shadow:0 30px 80px -30px #000a}'
    + '.mt-card h2{margin:14px 0 8px;font-size:22px}.mt-card p{margin:0;color:var(--muted,#a1a1aa);line-height:1.6;white-space:pre-wrap}'
    + '.mt-ic{width:52px;height:52px;margin:0 auto;border-radius:14px;display:grid;place-items:center;background:var(--warn-bg,#3a2a00);color:var(--warn,#f59e0b);font-size:26px;font-weight:700}'
    + '.mt-live{display:inline-flex;align-items:center;gap:6px;margin-top:18px;font-size:12px;color:var(--muted,#a1a1aa)}.mt-live i{width:7px;height:7px;border-radius:50%;background:var(--warn,#f59e0b);animation:mtp 1.6s infinite}'
    + '@keyframes mtp{50%{opacity:.3}}@media (prefers-reduced-motion:reduce){.mt-live i{animation:none}}'
    + '.mt-bar{position:fixed;left:50%;top:10px;transform:translateX(-50%);z-index:999;max-width:calc(100vw - 24px);display:flex;gap:8px;align-items:center;padding:7px 14px;border-radius:999px;font-size:12.5px;background:var(--warn-bg,#3a2a00);color:var(--text,#fafafa);border:1px solid var(--warn,#f59e0b);box-shadow:0 10px 30px -12px #0008}'
    + '.mt-bar b{color:var(--warn,#f59e0b)}';
  document.head.appendChild(css);
  var ov = null; var bar = null;
  function el(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
  function esc(s) { return String(s || '').replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function apply() {
    var block = state.enabled && isApp && role !== null && role !== 'admin';
    var banner = state.enabled && !block && (role === 'admin' || !isApp);
    if (block && !ov) {
      ov = el('div', 'mt-ov'); ov.setAttribute('role', 'alertdialog'); ov.setAttribute('aria-live', 'assertive');
      document.body.appendChild(ov);
    }
    if (ov) {
      if (!block) { ov.remove(); ov = null; }
      else ov.innerHTML = '<div class="mt-card"><div class="mt-ic">!</div><h2>DEPAI sedang maintenance</h2><p>' + esc(state.message || 'Kami sedang melakukan perbaikan. Halaman ini akan kembali otomatis begitu selesai.') + '</p><span class="mt-live"><i></i>Memantau status secara real-time…</span></div>';
    }
    if (banner && !bar) { bar = el('div', 'mt-bar'); bar.setAttribute('role', 'status'); document.body.appendChild(bar); }
    if (bar) {
      if (!banner) { bar.remove(); bar = null; }
      else bar.innerHTML = role === 'admin' ? '<b>Maintenance aktif</b><span>— hanya admin yang bisa memakai aplikasi.</span>' : '<b>Maintenance</b><span>' + esc(state.message || 'DEPAI sedang maintenance.') + '</span>';
    }
    document.dispatchEvent(new CustomEvent('depai:maintenance', { detail: state }));
  }
  function update(s) { var was = state.enabled; state = s || state; apply(); if (was && !state.enabled && isApp && role !== 'admin') location.reload(); }
  function connect() {
    if (!window.EventSource) return poll();
    var es = new EventSource('/api/system/maintenance/stream');
    es.addEventListener('maintenance', function (e) { try { update(JSON.parse(e.data)); } catch (_) { /* ignore */ } });
    es.onerror = function () { /* EventSource reconnects by itself; also poll once so state is never stale */ fetchOnce(); };
  }
  function fetchOnce() { fetch('/api/system/maintenance', { credentials: 'same-origin' }).then(function (r) { return r.json(); }).then(update).catch(function () {}); }
  function poll() { fetchOnce(); setInterval(fetchOnce, 5000); }
  window.DepaiMaintenance = { setRole: function (r) { role = r || 'user'; apply(); }, get state() { return state; } };
  if (!isApp) role = 'guest';
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', connect); else connect();
})();
