/* Small DOM helpers (no framework). All user/AI text is inserted via textContent or DOMPurify. */
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v; else if (k === 'html') el.innerHTML = v; else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (v === true) el.setAttribute(k, ''); else el.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}
export const icon = (name, cls = '') => h('i', { 'data-lucide': name, class: cls });
export function icons(root = document) { window.lucide?.createIcons({ root }); }
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function toast(msg, kind = '') {
  const t = h('div', { class: `toast ${kind}`, role: 'status' }, msg);
  document.getElementById('toasts').append(t); setTimeout(() => t.remove(), kind === 'err' ? 6000 : 3500);
}
export const fail = (e) => toast(e?.message || String(e), 'err');
export function modal(title, body, actions = []) {
  return new Promise((resolve) => {
    const close = (v) => { bg.remove(); resolve(v); };
    const bg = h('div', { class: 'modal-bg', onclick: (e) => { if (e.target === bg) close(null); } },
      h('div', { class: 'modal card', role: 'dialog', 'aria-modal': 'true' }, h('h3', {}, title), body,
        h('div', { class: 'row', style: { justifyContent: 'flex-end', marginTop: '18px' } },
          h('button', { class: 'btn', onclick: () => close(null) }, 'Batal'),
          ...actions.map((a) => h('button', { class: `btn ${a.primary ? 'btn-primary' : ''} ${a.danger ? 'btn-danger' : ''}`, onclick: async () => { const v = a.value ? await a.value() : true; if (v !== undefined) close(v); } }, a.label)))));
    document.body.append(bg); icons(bg);
    bg.querySelector('input,textarea,select')?.focus();
    bg.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(null); });
  });
}
export const confirmBox = (title, text, label = 'Lanjutkan', danger = false) => modal(title, h('p', { class: 'muted' }, text), [{ label, primary: !danger, danger, value: () => true }]);
export async function prompt(title, label, value = '', { placeholder = '', textarea = false } = {}) {
  const inp = textarea ? h('textarea', { class: 'input', placeholder, rows: 5 }) : h('input', { class: 'input', placeholder });
  inp.value = value;
  return modal(title, h('div', {}, h('label', { class: 'lbl' }, label), inp), [{ label: 'Simpan', primary: true, value: () => inp.value.trim() || undefined }]);
}
export const fmtDate = (d) => (d ? new Date(d).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' }) : '-');
export const fmtNum = (n) => new Intl.NumberFormat('id-ID').format(Number(n || 0));
export const fmtBytes = (b) => (b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1048576).toFixed(1)} MB`);
export function ago(d) { const s = (Date.now() - new Date(d)) / 1000; if (s < 60) return 'baru saja'; if (s < 3600) return `${Math.floor(s / 60)} mnt lalu`; if (s < 86400) return `${Math.floor(s / 3600)} jam lalu`; return `${Math.floor(s / 86400)} hari lalu`; }
export function empty(iconName, text, action) { const e = h('div', { class: 'empty' }, icon(iconName), h('div', {}, text)); if (action) e.append(h('div', { style: { marginTop: '14px' } }, action)); return e; }
export function badge(text, kind = '') { return h('span', { class: `badge ${kind}` }, text); }
export function toggle(checked, onchange) { const i = h('input', { type: 'checkbox' }); i.checked = !!checked; i.addEventListener('change', () => onchange(i.checked, i)); return h('label', { class: 'switch' }, i, h('span')); }

/** Markdown → sanitized HTML with code blocks (copy/download) and highlight.js. */
const EXT = { javascript: 'js', js: 'js', typescript: 'ts', ts: 'ts', jsx: 'jsx', tsx: 'tsx', python: 'py', py: 'py', html: 'html', css: 'css', json: 'json', bash: 'sh', sh: 'sh', shell: 'sh', sql: 'sql', php: 'php', markdown: 'md', md: 'md', yaml: 'yml', yml: 'yml' };
export function renderMarkdown(el, text) {
  const html = window.marked ? window.marked.parse(text || '', { gfm: true, breaks: false }) : esc(text);
  el.innerHTML = window.DOMPurify ? window.DOMPurify.sanitize(html) : esc(text);
  el.querySelectorAll('a').forEach((a) => { a.target = '_blank'; a.rel = 'noopener noreferrer'; });
  el.querySelectorAll('pre > code').forEach((code) => {
    const pre = code.parentElement; if (pre.parentElement.classList.contains('codeblock')) return;
    const lang = (code.className.match(/language-([\w+-]+)/) || [])[1] || 'text';
    try { if (window.hljs && lang !== 'text' && window.hljs.getLanguage(lang)) window.hljs.highlightElement(code); } catch {}
    const copy = h('button', { class: 'btn btn-ghost btn-sm', title: 'Copy code', onclick: async () => { await navigator.clipboard.writeText(code.textContent); copy.textContent = 'Tersalin'; setTimeout(() => { copy.replaceChildren(icon('copy'), ' Copy'); icons(copy); }, 1200); } }, icon('copy'), ' Copy');
    const dl = h('button', { class: 'btn btn-ghost btn-sm', title: 'Download code', onclick: () => {
      const a = h('a', { href: URL.createObjectURL(new Blob([code.textContent], { type: 'text/plain' })), download: `code.${EXT[lang] || 'txt'}` }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    } }, icon('download'), ' Download');
    const wrap = h('div', { class: 'codeblock' }, h('div', { class: 'cb-h' }, h('span', {}, lang), h('div', {}, copy, dl)));
    pre.replaceWith(wrap); wrap.append(pre);
  });
  icons(el);
}

// ---------- theme (Sistem / Gelap / Terang) ----------
export const THEME_ICON = { system: 'monitor', dark: 'moon', light: 'sun' };
export function themePicker(onpick) {
  const T = window.DepaiTheme; const wrap = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Tema' });
  const btns = ['system', 'dark', 'light'].map((m) => h('button', { type: 'button', role: 'radio', 'data-mode': m, onclick: () => { T.set(m); onpick?.(m); } }, icon(THEME_ICON[m]), T.LABELS[m]));
  const sync = () => btns.forEach((b) => { const on = b.dataset.mode === T.get(); b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); });
  wrap.append(...btns); sync(); window.addEventListener('depai:theme', sync); return wrap;
}
