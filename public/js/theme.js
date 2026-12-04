/* DEPAI theme + viewport guard. Loaded synchronously in <head> to avoid a flash of the wrong theme.
   Mode: 'system' | 'dark' | 'light'. For signed-in users the source of truth is user_settings.theme (backend);
   localStorage only caches the UI preference so the first paint matches (it is never used for auth). */
(function () {
  var KEY = 'depai.theme';
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;
  function mode() { try { var m = localStorage.getItem(KEY); return m === 'light' || m === 'dark' || m === 'system' ? m : 'dark'; } catch (e) { return 'dark'; } }
  function resolve(m) { return m === 'system' ? (mq && mq.matches ? 'light' : 'dark') : m; }
  function apply(m) {
    var t = resolve(m), root = document.documentElement;
    root.setAttribute('data-theme', t); root.setAttribute('data-theme-mode', m);
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t === 'light' ? '#f6f6f7' : '#080808');
    try { window.dispatchEvent(new CustomEvent('depai:theme', { detail: { mode: m, theme: t } })); } catch (e) {}
  }
  function set(m) { try { localStorage.setItem(KEY, m); } catch (e) {} apply(m); }
  if (mq) { var on = function () { if (mode() === 'system') apply('system'); }; mq.addEventListener ? mq.addEventListener('change', on) : mq.addListener(on); }
  window.DepaiTheme = { get: mode, set: set, resolved: function () { return resolve(mode()); }, LABELS: { system: 'Sistem', dark: 'Gelap', light: 'Terang' } };
  apply(mode());

  // Guest pages (landing / auth): [data-theme-toggle] cycles Sistem → Gelap → Terang (UI preference only).
  var ICON = { system: 'monitor', dark: 'moon', light: 'sun' }, ORDER = ['system', 'dark', 'light'];
  function paint() {
    var btns = document.querySelectorAll('[data-theme-toggle]');
    for (var i = 0; i < btns.length; i++) { var b = btns[i]; b.innerHTML = '<i data-lucide="' + ICON[mode()] + '"></i>'; b.title = 'Tema: ' + window.DepaiTheme.LABELS[mode()]; }
    if (btns.length && window.lucide) window.lucide.createIcons();
  }
  document.addEventListener('click', function (e) { var b = e.target.closest && e.target.closest('[data-theme-toggle]'); if (!b) return; set(ORDER[(ORDER.indexOf(mode()) + 1) % 3]); });
  window.addEventListener('depai:theme', paint);
  window.addEventListener('load', paint);

  // Block pinch / double-tap / ctrl+wheel / ctrl +/- page zoom (iOS Safari ignores user-scalable=no).
  var stop = function (e) { e.preventDefault(); };
  document.addEventListener('gesturestart', stop, { passive: false });
  document.addEventListener('gesturechange', stop, { passive: false });
  document.addEventListener('touchmove', function (e) { if (e.touches && e.touches.length > 1) e.preventDefault(); }, { passive: false });
  var lastTouch = 0;
  document.addEventListener('touchend', function (e) { var now = Date.now(); if (now - lastTouch < 300 && !(e.target.closest && e.target.closest('input,textarea,select,[contenteditable]'))) e.preventDefault(); lastTouch = now; }, { passive: false });
  window.addEventListener('wheel', function (e) { if (e.ctrlKey) e.preventDefault(); }, { passive: false });
  window.addEventListener('keydown', function (e) { if ((e.ctrlKey || e.metaKey) && ['+', '=', '-', '0'].indexOf(e.key) !== -1) e.preventDefault(); });
})();
