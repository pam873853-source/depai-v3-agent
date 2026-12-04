/* DEPAI landing: repeatable scroll reveal, light parallax, hero agent demo, live pricing. */
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
window.lucide?.createIcons();
document.getElementById('yr').textContent = new Date().getFullYear();

// nav
const nav = document.getElementById('nav');
addEventListener('scroll', () => nav.classList.toggle('scrolled', scrollY > 8), { passive: true });
const burger = document.getElementById('burger'); const links = document.getElementById('navLinks');
burger.addEventListener('click', () => { const o = links.classList.toggle('open'); burger.setAttribute('aria-expanded', String(o)); });
links.addEventListener('click', (e) => { if (e.target.tagName === 'A') links.classList.remove('open'); });

// session-aware CTA
fetch('/api/auth/me', { credentials: 'same-origin' }).then((r) => r.json()).then((d) => {
  if (d.user) { const l = document.getElementById('navLogin'); l.textContent = 'Dashboard'; l.href = '/app'; document.getElementById('navStart').href = '/app'; }
}).catch(() => {});

// stagger delays
document.querySelectorAll('.stagger').forEach((el) => {
  const sib = [...el.parentElement.children].filter((c) => c.classList.contains('stagger'));
  el.style.setProperty('--d', `${sib.indexOf(el) * 80}ms`);
});
// Repeatable reveal: toggles .visible whenever an element enters/leaves the viewport
const io = new IntersectionObserver((entries) => {
  for (const e of entries) e.target.classList.toggle('visible', e.isIntersecting);
}, { threshold: 0.12, rootMargin: '0px 0px -6% 0px' });
document.querySelectorAll('.reveal').forEach((el) => (reduce ? el.classList.add('visible') : io.observe(el)));

// light parallax
if (!reduce) {
  const px = [...document.querySelectorAll('.parallax')];
  let ticking = false;
  addEventListener('scroll', () => {
    if (ticking) return; ticking = true;
    requestAnimationFrame(() => { for (const el of px) if (el.classList.contains('visible')) el.style.transform = `translateY(${-(scrollY * Number(el.dataset.speed || 0.05))}px)`; ticking = false; });
  }, { passive: true });
}

// Hero demo: user instructs → AI analyzes → folder → code → terminal → tests pass → done (loops)
const demo = document.getElementById('heroDemo');
const sleep = (ms) => new Promise((r) => setTimeout(r, reduce ? 0 : ms));
const el = (cls, html) => { const d = document.createElement('div'); d.className = cls; d.innerHTML = html; demo.appendChild(d); requestAnimationFrame(() => requestAnimationFrame(() => d.classList.add('in'))); return d; };
async function typeInto(node, text) { for (let i = 1; i <= text.length; i++) { node.textContent = text.slice(0, i); await sleep(18); } }
async function step(text) { const s = el('d-step run', `<span class="st">◌</span><span>${text}</span>`); await sleep(650); s.className = 'd-step ok in'; s.firstChild.textContent = '✓'; }
async function runDemo() {
  for (;;) {
    demo.innerHTML = '';
    const u = el('d-msg user', '<div class="av">U</div><div class="bd"></div>');
    await typeInto(u.querySelector('.bd'), 'Buatkan REST API todo dengan Express + test.');
    await sleep(400);
    el('d-msg', '<div class="av"><img src="/assets/logo.svg" alt=""></div><div class="bd">Menganalisis permintaan… memilih <b>openai/gpt-oss-120b</b> (coding).</div>');
    await sleep(700);
    await step('create_directory src/ test/');
    await step('write_file src/app.js');
    await step('write_file test/app.test.js');
    const t = el('d-term', '');
    const lines = ['$ npm test', '▶ POST and GET items', '  ✔ creates item (12ms)', '  ✔ lists items (3ms)', '<span class="g">ℹ pass 2  ℹ fail 0</span>'];
    for (const l of lines) { t.innerHTML += (t.innerHTML ? '\n' : '') + l; await sleep(380); }
    await sleep(300);
    el('d-done', '<b>PROJECT COMPLETED</b> · 4 file dibuat · 0 error · testing: passed · <span class="muted">Download ZIP · Push to GitHub</span>');
    await sleep(reduce ? 60000 : 4200);
  }
}
runDemo();

// Computer Mode terminal ticker
const cmTerm = document.getElementById('cmTerm');
const cmLines = ['$ npm install', 'added 64 packages in 2.1s', '$ node --check src/index.js', '$ npm test', '✔ health endpoint (8ms)', 'ℹ pass 1 ℹ fail 0', '$ start_preview npm start', 'Listening on 5101'];
let ci = 0; setInterval(() => { if (reduce) return; cmTerm.textContent = cmLines.slice(Math.max(0, ci - 6), ci + 1).join('\n'); ci = (ci + 1) % cmLines.length; }, 900);
cmTerm.textContent = cmLines.slice(0, 6).join('\n');

// Pricing from the database (pricing_plans)
const fmt = (c, cur) => (c === 0 ? 'Gratis' : new Intl.NumberFormat('id-ID', { style: 'currency', currency: cur || 'USD', maximumFractionDigits: 0 }).format(c / 100));
fetch('/api/system/pricing').then((r) => r.json()).then((plans) => {
  const box = document.getElementById('prices');
  box.innerHTML = '';
  plans.forEach((p, i) => {
    const d = document.createElement('div'); d.className = `price card reveal stagger${i === 1 ? ' hl' : ''}`; d.dataset.anim = 'up'; d.style.setProperty('--d', `${i * 90}ms`);
    d.innerHTML = `<h3></h3><div class="amt"></div><div class="muted small"></div><ul></ul><a class="btn ${i === 1 ? 'btn-primary' : ''}" href="/register">Pilih ${'' }</a>`;
    d.querySelector('h3').textContent = p.name; d.querySelector('.amt').textContent = fmt(p.price_cents, p.currency);
    d.querySelector('.small').textContent = p.price_cents ? `per ${p.interval === 'year' ? 'tahun' : 'bulan'}` : 'selamanya';
    d.querySelector('a').textContent = `Pilih ${p.name}`;
    const ul = d.querySelector('ul'); for (const f of p.features || []) { const li = document.createElement('li'); li.textContent = f; ul.appendChild(li); }
    box.appendChild(d); reduce ? d.classList.add('visible') : io.observe(d);
  });
}).catch(() => { document.getElementById('prices').innerHTML = '<div class="muted">Paket tidak dapat dimuat.</div>'; });
