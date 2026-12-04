/* Inline agent rendering for the chat thread (Agent · Computer · Multi-Agent · OpenCode modes).
   Everything the agent does streams into one full-width chat message: narrative text, step rows
   (expandable to the full file content / terminal output), approvals, preview and the PROJECT COMPLETED card. */
import { get, post, download } from '../api.js';
import { h, icon, icons, toast, fail, modal, renderMarkdown } from '../ui.js';

export const ROLE_ICON = { planner: 'map', researcher: 'search', coder: 'code-2', tester: 'flask-conical', debugger: 'bug', reviewer: 'eye', documenter: 'book-open', orchestrator: 'monitor', opencode: 'square-terminal' };
export const ROLE_LABEL = { planner: 'Planner', researcher: 'Research', coder: 'Coding', tester: 'Testing', debugger: 'Debugging', reviewer: 'Review', documenter: 'Documentation' };

const TOOL_TEXT = {
  write_file: (a) => ['file-plus-2', `Menulis ${a.path}`], edit_file: (a) => ['file-pen', `Mengedit ${a.path}`], read_file: (a) => ['file-search', `Membaca ${a.path}`],
  delete_file: (a) => ['file-x', `Menghapus ${a.path}`], create_directory: (a) => ['folder-plus', `Membuat folder ${a.path}`], list_files: (a) => ['folder-tree', `Melihat struktur ${a.path || '/'}`],
  search_files: (a) => ['search', `Mencari "${a.query || a.pattern || ''}"`], run_command: (a) => ['terminal', `$ ${a.command}`], start_preview: (a) => ['play', `Preview: ${a.command}`],
  web_research: (a) => ['globe', `Riset web: ${a.query || ''}`], finish: () => ['flag', 'Menyelesaikan task'],
};
const toolText = (tool, a = {}) => (TOOL_TEXT[tool] ? TOOL_TEXT[tool](a) : ['wrench', `${tool} ${a.path || a.command || ''}`]);
const langOf = (p = '') => (p.split('.').pop() || '').toLowerCase();

export function showPreview(url, label) {
  const frame = h('iframe', { class: 'preview-frame', src: url, sandbox: 'allow-scripts allow-forms', title: 'Preview project' });
  modal(label, h('div', {}, h('div', { class: 'row', style: { marginBottom: '8px' } }, h('a', { class: 'btn btn-sm', href: url, target: '_blank', rel: 'noopener' }, icon('external-link'), 'Buka di tab baru'),
    h('button', { class: 'btn btn-sm', onclick: () => (frame.src = url) }, icon('refresh-cw'), 'Reload')), h('div', { style: { height: '65vh', border: '1px solid var(--border)', borderRadius: '10px', overflow: 'hidden' } }, frame)));
  document.querySelector('.modal')?.style.setProperty('max-width', '1000px');
}

export function completedCard(s, { onOpenFiles } = {}) {
  const title = s.status === 'completed' ? 'PROJECT COMPLETED' : s.status === 'cancelled' ? 'TASK DIHENTIKAN' : 'TASK SELESAI DENGAN MASALAH';
  const files = [...(s.created || []).map((p) => ['+', p]), ...(s.modified || []).map((p) => ['~', p]), ...(s.deleted || []).map((p) => ['-', p])];
  const card = h('div', { class: 'done-card' }, h('h4', {}, title),
    h('div', { class: 'kv' }, h('span', { class: 'muted' }, 'Project'), h('b', {}, s.projectName || '-'), h('span', { class: 'muted' }, 'File dibuat'), h('span', {}, String(s.filesCreated ?? 0)),
      h('span', { class: 'muted' }, 'File diubah'), h('span', {}, String(s.filesModified ?? 0)), h('span', { class: 'muted' }, 'File dihapus'), h('span', {}, String(s.filesDeleted || 0)),
      h('span', { class: 'muted' }, 'Error'), h('span', {}, String(s.errors ?? 0)), h('span', { class: 'muted' }, 'Testing'), h('span', {}, h('span', { class: `badge ${s.testStatus === 'passed' ? 'ok' : s.testStatus === 'failed' ? 'err' : ''}` }, s.testStatus || '-')),
      h('span', { class: 'muted' }, 'Model'), h('span', { class: 'mono tiny' }, s.model || s.engine || '-'), s.version ? h('span', { class: 'muted' }, 'Versi') : null, s.version ? h('span', {}, `v${s.version}`) : null),
    s.github ? h('div', { class: 'small', style: { marginTop: '8px' } }, s.github.pushed ? `Auto Push berhasil → ${s.github.repo}@${s.github.branch}` : s.github.error ? `Auto Push dilewati: ${s.github.error}` : `GitHub: ${s.github.repo}@${s.github.branch} (mode ${s.github.mode}, belum di-push)`) : null,
    files.length ? h('details', { class: 'dc-files' }, h('summary', {}, `File yang dibuat/diubah (${files.length})`), h('pre', {}, files.map(([k, p]) => `${k} ${p}`).join('\n'))) : null,
    h('details', { class: 'dc-files', open: true }, h('summary', {}, 'Struktur folder'), h('pre', {}, (s.tree || []).slice(0, 400).join('\n') || '(kosong)')),
    h('div', { class: 'row', style: { flexWrap: 'wrap' } },
      onOpenFiles ? h('button', { class: 'btn btn-sm', onclick: () => onOpenFiles() }, icon('folder-open'), 'Buka file & editor') : null,
      h('button', { class: 'btn btn-primary btn-sm', onclick: () => download(s.downloadUrl || `/api/projects/${s.projectId}/export`, `${s.projectName || 'project'}.zip`).catch(fail) }, icon('download'), 'Download ZIP'),
      h('a', { class: 'btn btn-sm', href: `#/github/${s.projectId}` }, icon('github'), 'Push to GitHub'), h('a', { class: 'btn btn-sm', href: `#/projects/${s.projectId}` }, icon('history'), 'Versions')));
  icons(card); return card;
}

/** Create a live agent message. Returns { el, onEvent, setStopped }. */
export function agentMessage({ modeLabel, onOpenFile, onOpenFiles, onFsChanged, onProject, onTask, scroll }) {
  const status = h('span', { class: 'tiny muted' }, 'Memulai…');
  const bar = h('i', { style: { width: '2%' } });
  const head = h('div', { class: 'ag-head' }, h('span', { class: 'badge' }, icon('sparkles'), modeLabel), status, h('span', { class: 'grow' }), h('div', { class: 'prog', style: { width: '120px' } }, bar));
  const pipeline = h('div', { class: 'pipeline ag-pipe', hidden: true });
  const flow = h('div', { class: 'ag-flow' });
  const el = h('div', { class: 'msg ai agent' }, h('div', { class: 'av' }, h('img', { src: '/assets/logo.svg', alt: '' })), h('div', { class: 'bd' }, head, pipeline, flow));
  const steps = new Map(); let lastCmd = null; let ocText = null; let lastNarr = null;
  const sc = () => scroll?.();

  function narrative(text) {
    const md = h('div', { class: 'md ag-text' }); renderMarkdown(md, text); flow.append(md); lastNarr = md; sc(); return md;
  }
  function step(ic, text, details, badgeText) {
    const badge = h('span', { class: 'badge' }, icon('loader', 'spin'), badgeText || 'berjalan');
    const body = h('div', { class: 'ag-step-body', hidden: true });
    if (details) body.append(details);
    const row = h('button', { type: 'button', class: 'ag-step-h', 'aria-expanded': 'false', onclick: () => { body.hidden = !body.hidden; row.setAttribute('aria-expanded', String(!body.hidden)); } },
      icon(ic), h('span', { class: 'grow mono' }, text), badge, icon('chevron-down', 'chev'));
    const wrap = h('div', { class: 'ag-step' }, row, body); flow.append(wrap); icons(wrap); lastNarr = null; sc();
    return { wrap, body, badge, setBadge: (ok, txt) => { badge.className = `badge ${ok ? 'ok' : 'err'}`; badge.textContent = txt || (ok ? 'ok' : 'error'); wrap.classList.add(ok ? 'ok' : 'err'); } };
  }
  function codeBlock(path, content, { openable = true } = {}) {
    return h('div', { class: 'ag-code' }, h('div', { class: 'ag-code-h' }, icon('file-code-2'), h('span', { class: 'mono grow' }, path), h('span', { class: 'tiny muted' }, `${(content || '').split('\n').length} baris`),
      openable && onOpenFile ? h('button', { class: 'btn btn-ghost btn-sm', onclick: (e) => { e.stopPropagation(); onOpenFile(path); } }, icon('external-link'), 'Buka di editor') : null),
    h('pre', { class: `lang-${langOf(path)}` }, content || ''));
  }
  function approval(d) {
    const [ic, text] = toolText(d.tool, d.args || {});
    const actions = h('div', { class: 'row' }, h('button', { class: 'btn btn-primary btn-sm', onclick: () => decide(true) }, icon('check'), 'Approve'), h('button', { class: 'btn btn-danger btn-sm', onclick: () => decide(false) }, icon('x'), 'Reject'));
    const box = h('div', { class: 'ev approval' }, h('div', { class: 'eh' }, icon('shield-alert'), h('b', { class: 'grow' }, 'Persetujuan diperlukan')), h('div', { class: 'mono small', style: { margin: '6px 0' } }, text),
      d.args?.content ? codeBlock(d.args.path, d.args.content, { openable: false }) : null, h('div', { class: 'tiny', style: { margin: '6px 0' } }, 'Alasan: ' + (d.reasons || []).join(', ')), actions);
    async function decide(approve) {
      try { await post(`/api/agent/tool-calls/${d.id}/decision`, { approve }); actions.replaceWith(h('span', { class: `badge ${approve ? 'ok' : 'err'}` }, approve ? 'Disetujui' : 'Ditolak')); status.textContent = 'Berjalan…'; } catch (e) { fail(e); }
    }
    flow.append(box); icons(box); status.textContent = 'Menunggu persetujuanmu…'; sc(); void ic;
  }

  async function onEvent(e, d) {
    switch (e) {
      case 'project': onProject?.(d); break;
      case 'task': onTask?.(d.id); if (d.roles) { pipeline.hidden = false; pipeline.innerHTML = ''; for (const r of d.roles.filter((x) => x !== 'orchestrator')) pipeline.append(h('div', { class: 'pipe', 'data-role': r }, icon(ROLE_ICON[r] || 'circle'), ROLE_LABEL[r] || r)); icons(pipeline); }
        status.textContent = `Berjalan · maks ${d.maxIterations || '-'} iterasi`; break;
      case 'model': head.querySelector('.badge').title = d.reason || ''; head.querySelector('.badge').lastChild.textContent = `${modeLabel} · ${d.model}`; break;
      case 'agent': {
        const p = pipeline.querySelector(`[data-role="${d.role}"]`); if (p) p.className = `pipe ${d.status}`;
        if (d.status === 'running' && !pipeline.hidden) flow.append(h('div', { class: 'ag-role' }, `${ROLE_LABEL[d.role] || d.role} agent`));
        else if (d.status === 'failed') step('x-circle', `${ROLE_LABEL[d.role] || d.role}: gagal`, h('pre', {}, d.error || '')).setBadge(false, 'gagal');
        else if (d.status === 'completed' && !pipeline.hidden && d.output) narrative(d.output.slice(0, 4000));
        break;
      }
      case 'iteration': bar.style.width = `${Math.max(4, Math.round((d.iteration / d.max) * 100))}%`; status.textContent = `${ROLE_LABEL[d.role] || 'Agent'} · iterasi ${d.iteration}/${d.max}`; break;
      case 'thought': if (lastNarr) { lastNarr.raw = (lastNarr.raw || '') + '\n\n' + d.text; renderMarkdown(lastNarr, lastNarr.raw); } else { const m = narrative(d.text); m.raw = d.text; } break;
      case 'tool_call': {
        const a = d.args || {}; const [ic, text] = toolText(d.tool, a);
        let details = null;
        if ((d.tool === 'write_file') && typeof a.content === 'string') details = codeBlock(a.path, a.content);
        else if (d.tool === 'edit_file') details = h('div', { class: 'ag-code' }, h('div', { class: 'ag-code-h' }, icon('file-pen'), h('span', { class: 'mono grow' }, a.path), onOpenFile ? h('button', { class: 'btn btn-ghost btn-sm', onclick: (ev) => { ev.stopPropagation(); onOpenFile(a.path); } }, icon('external-link'), 'Buka di editor') : null),
          h('pre', { class: 'diff del' }, String(a.old_string ?? '').split('\n').map((l) => '- ' + l).join('\n')), h('pre', { class: 'diff add' }, String(a.new_string ?? '').split('\n').map((l) => '+ ' + l).join('\n')));
        else if (d.tool !== 'run_command' && d.tool !== 'start_preview') details = h('pre', {}, JSON.stringify(a, null, 2).slice(0, 4000));
        const s = step(ic, text, details, d.permission === 'approval' ? 'menunggu' : 'berjalan'); steps.set(d.id, s);
        if (d.tool === 'run_command') lastCmd = s;
        break;
      }
      case 'tool_result': { const s = steps.get(d.id); if (s) { s.setBadge(d.ok); if (d.summary && !s.body.childNodes.length) s.body.append(h('div', { class: 'tiny muted' }, d.summary)); } break; }
      case 'terminal': {
        const out = h('pre', { class: 'ag-term' }, `$ ${d.command}\n${d.stdout || ''}${d.stderr || ''}\n[exit ${d.exitCode} · ${d.durationMs}ms]`);
        if (lastCmd) { lastCmd.body.innerHTML = ''; lastCmd.body.append(out); if (d.exitCode !== 0) lastCmd.body.hidden = false; lastCmd.setBadge(d.exitCode === 0, `exit ${d.exitCode}`); lastCmd = null; }
        else step('terminal', `$ ${d.command}`, out).setBadge(d.exitCode === 0, `exit ${d.exitCode}`);
        break;
      }
      case 'fs_changed': onFsChanged?.(d); break;
      case 'approval_required': approval(d); break;
      case 'preview': { const s = step('play', 'Preview berjalan', h('div', { class: 'row' }, h('button', { class: 'btn btn-sm', onclick: () => showPreview(d.url, 'Preview') }, icon('external-link'), 'Buka preview'))); s.setBadge(true, 'siap'); s.body.hidden = false; break; }
      case 'log': flow.append(h('div', { class: `ag-log ${d.level === 'warn' ? 'warn' : ''}` }, icon(d.level === 'warn' ? 'alert-triangle' : 'info'), d.text)); icons(flow.lastChild); sc(); break;
      case 'opencode_text': if (!ocText) { ocText = narrative(''); } renderMarkdown(ocText, d.text); sc(); break;
      case 'opencode_status': status.textContent = `OpenCode: ${d?.type || ''}`; break;
      case 'opencode_permission': {
        if (!d.id) break;
        const row = h('div', { class: 'row' }, ...['once', 'always', 'reject'].map((r) => h('button', { class: `btn btn-sm ${r === 'reject' ? 'btn-danger' : r === 'once' ? 'btn-primary' : ''}`, onclick: async () => {
          try { await post(`/api/opencode/permission/${encodeURIComponent(d.id)}`, { reply: r, projectId: d.projectId }); row.replaceWith(h('span', { class: 'badge' }, `Dijawab: ${r}`)); } catch (er) { fail(er); } } }, r)));
        const box = h('div', { class: 'ev approval' }, h('div', { class: 'eh' }, icon('shield-alert'), h('b', {}, `OpenCode meminta izin: ${d.permission || d.type || ''}`)), h('pre', {}, (d.patterns || []).join('\n')), row);
        flow.append(box); icons(box); sc(); break;
      }
      case 'done': bar.style.width = '100%'; status.textContent = d.status === 'completed' ? 'Selesai' : d.status; flow.append(completedCard(d, { onOpenFiles })); sc(); break;
      case 'error':
        if (d.cancelled) step('x-octagon', 'Dihentikan', null).setBadge(false, 'stop');
        else { flow.append(h('div', { class: 'ag-error', role: 'alert' }, icon('x-octagon'), h('div', {}, h('b', {}, 'Gagal menjalankan tugas'), h('div', {}, d.message || 'Terjadi kesalahan')))); icons(flow.lastChild); sc(); }
        status.textContent = d.cancelled ? 'Dihentikan' : 'Gagal'; break;
      default: break;
    }
  }
  return { el, onEvent, setStatus: (t) => (status.textContent = t), fail: (msg) => onEvent('error', { message: msg }) };
}

/** Render a stored agent result (after reload): summary text, PROJECT COMPLETED card and lazily-loaded steps. */
export function storedAgentMessage(m, { onOpenFiles }) {
  const s = m.metadata.projectCompleted;
  const md = h('div', { class: 'md' }); renderMarkdown(md, m.content || s.summary || '');
  const stepsBox = h('div', { class: 'ag-flow' });
  const more = s.taskId ? h('button', { class: 'btn btn-ghost btn-sm', onclick: async () => {
    more.disabled = true;
    try {
      const t = await get(`/api/agent/tasks/${s.taskId}`);
      for (const c of t.toolCalls) {
        const [ic, text] = toolText(c.tool_name, c.arguments || {});
        const det = c.tool_name === 'write_file' && c.arguments?.content ? h('pre', {}, c.arguments.content) : h('pre', {}, JSON.stringify(c.arguments || {}, null, 2).slice(0, 4000));
        const body = h('div', { class: 'ag-step-body', hidden: true }, det);
        const row = h('button', { type: 'button', class: 'ag-step-h', onclick: () => (body.hidden = !body.hidden) }, icon(ic), h('span', { class: 'grow mono' }, text), h('span', { class: `badge ${c.status === 'completed' ? 'ok' : c.status === 'failed' || c.status === 'rejected' ? 'err' : ''}` }, c.status), icon('chevron-down', 'chev'));
        stepsBox.append(h('div', { class: 'ag-step' }, row, body));
      }
      if (!t.toolCalls.length) stepsBox.append(h('div', { class: 'tiny muted' }, 'Tidak ada langkah tercatat.'));
      icons(stepsBox); more.remove();
    } catch (e) { fail(e); more.disabled = false; }
  } }, icon('list-tree'), 'Lihat langkah kerja') : null;
  const el = h('div', { class: 'msg ai agent', 'data-id': m.id }, h('div', { class: 'av' }, h('img', { src: '/assets/logo.svg', alt: '' })),
    h('div', { class: 'bd' }, h('div', { class: 'ag-head' }, h('span', { class: 'badge' }, icon('sparkles'), `${m.metadata.modeLabel || 'Agent'}${m.model ? ' · ' + m.model : ''}`)), md, more, stepsBox, completedCard(s, { onOpenFiles })));
  icons(el); return el;
}
