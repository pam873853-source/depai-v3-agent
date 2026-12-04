import { get, sse } from '../api.js';
import { h, icon, icons, toast, fail, renderMarkdown } from '../ui.js';

export async function render(root) {
  const d = await get('/api/manage/models');
  const model = h('select', { class: 'input' }, h('option', { value: 'auto' }, 'Auto Model Router'), ...d.models.filter((m) => m.enabled && m.available !== false).map((m) => h('option', { value: m.modelId }, `${m.modelId} (${m.category})`)));
  const sys = h('textarea', { class: 'input', rows: 4, placeholder: 'System prompt (opsional)' });
  const prompt = h('textarea', { class: 'input', rows: 8, placeholder: 'Prompt…' });
  const num = (v, min, max, step) => h('input', { class: 'input', type: 'number', value: v, min, max, step });
  const temp = num(0.7, 0, 2, 0.1); const maxT = num(1024, 16, 32768, 1); const topP = num(1, 0, 1, 0.05);
  const out = h('div', { class: 'md', style: { minHeight: '200px' } }); const meta = h('div', { class: 'tiny muted' }); const reason = h('pre', { class: 'diff', hidden: true, style: { maxHeight: '160px', overflow: 'auto' } });
  let ctl = null;
  const run = h('button', { class: 'btn btn-primary', onclick: async () => {
    if (ctl) { ctl.abort(); return; }
    if (!prompt.value.trim()) { toast('Prompt kosong', 'err'); return; }
    ctl = new AbortController(); run.textContent = 'Stop'; out.innerHTML = ''; reason.textContent = ''; reason.hidden = true; meta.textContent = '';
    let text = '';
    try {
      await sse('/api/manage/playground', { model: model.value, system: sys.value, prompt: prompt.value, temperature: Number(temp.value), maxTokens: Number(maxT.value), topP: Number(topP.value) }, (ev, data) => {
        if (ev === 'meta') meta.textContent = `Model: ${data.model} — ${data.reason}`;
        else if (ev === 'delta') { text += data.text; renderMarkdown(out, text); }
        else if (ev === 'reasoning') { reason.hidden = false; reason.textContent += data.text; }
        else if (ev === 'error') toast(data.message, 'err');
        else if (ev === 'done') meta.textContent += ` · ${data.latencyMs} ms` + (data.usage ? ` · ${data.usage.prompt_tokens} in / ${data.usage.completion_tokens} out tokens` : '');
      }, { signal: ctl.signal });
    } catch (e) { if (e.name !== 'AbortError') fail(e); }
    ctl = null; run.textContent = 'Jalankan';
  } }, 'Jalankan');
  root.append(h('div', { class: 'page' }, h('div', { class: 'page-h' }, h('div', {}, h('h2', {}, 'AI Playground'), h('p', { class: 'muted' }, 'Uji model Groq langsung dengan parameter mentah. Hasil tidak disimpan sebagai percakapan, tetapi tercatat di Usage.'))),
    h('div', { class: 'grid g2' }, h('div', { class: 'card pad col' }, h('label', { class: 'lbl' }, 'Model'), model, h('label', { class: 'lbl' }, 'System'), sys, h('label', { class: 'lbl' }, 'User'), prompt,
      h('div', { class: 'grid g3' }, h('div', {}, h('label', { class: 'lbl' }, 'Temperature'), temp), h('div', {}, h('label', { class: 'lbl' }, 'Max tokens'), maxT), h('div', {}, h('label', { class: 'lbl' }, 'Top P'), topP)), h('div', { class: 'row', style: { justifyContent: 'flex-end' } }, run)),
    h('div', { class: 'card pad col' }, h('b', {}, 'Output'), meta, reason, out))));
  icons(root);
}
