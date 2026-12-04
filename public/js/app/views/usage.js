import { get } from '../api.js';
import { h, icons, fmtNum, fmtDate, badge, empty } from '../ui.js';

export async function render(root) {
  const days = h('select', { class: 'input', style: { maxWidth: '140px' } }, ...[7, 30, 90].map((d) => h('option', { value: d, selected: d === 30 }, `${d} hari`)));
  const page = h('div', { class: 'page' }); const body = h('div'); root.append(page);
  page.append(h('div', { class: 'page-h' }, h('div', {}, h('h2', {}, 'Usage Analytics'), h('p', { class: 'muted' }, 'Data nyata dari tabel usage_records & usage_analytics (setiap panggilan Groq dicatat).')), days), body);
  const charts = [];
  async function load() {
    charts.forEach((c) => c.destroy()); charts.length = 0; body.innerHTML = '';
    const u = await get(`/api/manage/usage?days=${days.value}`);
    const st = (l, v) => h('div', { class: 'card pad stat' }, h('b', {}, fmtNum(v)), h('span', {}, l));
    body.append(h('div', { class: 'grid g4' }, st('Request', u.totals.requests), st('Prompt tokens', u.totals.prompt_tokens), st('Completion tokens', u.totals.completion_tokens), st('Error', u.totals.errors)),
      h('div', { class: 'grid g4', style: { marginTop: '12px' } }, st('Project', u.counts.projects), st('Percakapan', u.counts.conversations), st('Agent task', u.counts.agent_tasks), st('Model dipakai', u.byModel.length)));
    if (!u.daily.length) { body.append(h('div', { class: 'card', style: { marginTop: '14px' } }, empty('bar-chart-3', 'Belum ada pemakaian pada periode ini.'))); icons(body); }
    else {
      const c1 = h('canvas'); const c2 = h('canvas');
      body.append(h('div', { class: 'grid g2', style: { marginTop: '14px' } }, h('div', { class: 'card pad' }, h('b', {}, 'Token per hari'), h('div', { style: { height: '260px' } }, c1)), h('div', { class: 'card pad' }, h('b', {}, 'Request per model'), h('div', { style: { height: '260px' } }, c2))));
      if (window.Chart) {
        const cv = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
        const light = document.documentElement.dataset.theme === 'light';
        const pal = light ? ['#0a0a0a', '#52525b', '#71717a', '#a1a1aa', '#d4d4d8', '#e4e4e7'] : ['#F5F5F5', '#a1a1aa', '#71717a', '#52525b', '#3f3f46', '#27272a'];
        Chart.defaults.color = cv('--muted'); Chart.defaults.borderColor = cv('--border');
        charts.forEach((c) => c.destroy()); charts.length = 0;
        const labels = u.daily.map((r) => new Date(r.day).toLocaleDateString('id-ID', { day: '2-digit', month: 'short' }));
        charts.push(new Chart(c1, { type: 'bar', data: { labels, datasets: [{ label: 'Prompt', data: u.daily.map((r) => +r.prompt_tokens), backgroundColor: pal[2] }, { label: 'Completion', data: u.daily.map((r) => +r.completion_tokens), backgroundColor: pal[0] }] }, options: { maintainAspectRatio: false, scales: { x: { stacked: true }, y: { stacked: true } } } }));
        charts.push(new Chart(c2, { type: 'doughnut', data: { labels: u.byModel.map((m) => m.model), datasets: [{ data: u.byModel.map((m) => m.requests), backgroundColor: pal }] }, options: { maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } } } }));
      }
    }
    if (u.byModel.length) body.append(h('div', { class: 'card', style: { marginTop: '14px' } }, h('div', { class: 'tbl-wrap' }, h('table', { class: 'tbl' }, h('thead', {}, h('tr', {}, h('th', {}, 'Model'), h('th', {}, 'Request'), h('th', {}, 'Token'), h('th', {}, 'Latensi rata-rata'))),
      h('tbody', {}, ...u.byModel.map((m) => h('tr', {}, h('td', { class: 'mono small' }, m.model), h('td', {}, fmtNum(m.requests)), h('td', {}, fmtNum(m.tokens)), h('td', {}, `${m.avg_latency ?? '-'} ms`))))))));
  }
  days.addEventListener('change', load); await load();
  const onTheme = () => load(); window.addEventListener('depai:theme', onTheme);
  return () => { window.removeEventListener('depai:theme', onTheme); charts.forEach((c) => c.destroy()); };
}
