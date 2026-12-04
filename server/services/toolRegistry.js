'use strict';
/**
 * Backend Tool Registry — the ONLY way the AI can touch a workspace.
 * Every call: permission check (agent_permissions) → optional user approval (persisted, cross-instance) →
 * execution in the isolated Execution Service → audit row in agent_tool_calls.
 */
const db = require('../db/pool');
const { executor } = require('./executorClient');
const { permissionForCommand } = require('./permissions');
const groq = require('./groq');

const TOOLS = [
  { name: 'list_files', perm: 'directory_listing', description: 'List the full file tree of the project workspace (ignores node_modules/.git contents).', parameters: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'read_file', perm: 'file_read', description: 'Read a text file from the workspace.', parameters: { type: 'object', properties: { path: { type: 'string', description: 'Relative path, e.g. src/index.js' } }, required: ['path'] } },
  { name: 'write_file', perm: 'file_write', description: 'Create or overwrite a file with the COMPLETE content. Parent folders are created automatically.', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } },
  { name: 'edit_file', perm: 'file_edit', description: 'Replace an exact unique snippet in a file (old_string must match exactly once unless replace_all).', parameters: { type: 'object', properties: { path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' }, replace_all: { type: 'boolean' } }, required: ['path', 'old_string', 'new_string'] } },
  { name: 'delete_file', perm: 'file_delete', description: 'Delete a file or folder (may require user approval).', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
  { name: 'create_directory', perm: 'file_write', description: 'Create a folder (recursive).', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } },
  { name: 'search_files', perm: 'file_read', description: 'Case-insensitive text search across workspace files. Returns path:line matches.', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
  { name: 'run_command', perm: null, description: 'Run a command in the sandboxed workspace (no shell; allowlisted binaries: node, npm, npx, git, python3, pip, pytest, php, ls, cat, grep, find, mkdir, cp, mv, rm, tsc, ...). Chain with && only. No pipes/redirects. Do NOT start long-running servers here; use start_preview.', parameters: { type: 'object', properties: { command: { type: 'string' }, cwd: { type: 'string', description: 'Relative working dir, default "."' } }, required: ['command'] } },
  { name: 'start_preview', perm: 'project_preview', description: 'Start a long-running dev server in the background (it receives PORT env). Returns a preview id.', parameters: { type: 'object', properties: { command: { type: 'string', description: 'e.g. "npm run dev" or "node server.js"' } }, required: ['command'] } },
  { name: 'web_research', perm: 'web_research', description: 'Search the web for up-to-date information (docs, versions, APIs). Returns a summarized answer with sources.', parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] } },
  { name: 'finish', perm: null, description: 'Call when the task is fully done and verified. Provide a concise summary of what was built/changed and test results.', parameters: { type: 'object', properties: { summary: { type: 'string' }, tests_passed: { type: 'boolean', description: 'true if tests/verification passed, false if failed, omit if no tests' } }, required: ['summary'] } },
];

function toolDefs(allowed) {
  return TOOLS.filter((t) => !allowed || allowed.includes(t.name)).map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForApproval(ctx, callId) {
  const deadline = Date.now() + 10 * 60 * 1000;
  await db.query(`UPDATE agent_tasks SET status='waiting_approval' WHERE id=$1`, [ctx.taskId]);
  try {
    while (Date.now() < deadline) {
      if (ctx.signal?.aborted) return false;
      const r = await db.one('SELECT status FROM agent_tool_calls WHERE id=$1', [callId]);
      if (r.status === 'approved') return true;
      if (r.status === 'rejected') return false;
      const t = await db.one('SELECT status FROM agent_tasks WHERE id=$1', [ctx.taskId]);
      if (t?.status === 'cancelled') return false;
      await sleep(800);
    }
    return false;
  } finally {
    await db.query(`UPDATE agent_tasks SET status='running' WHERE id=$1 AND status='waiting_approval'`, [ctx.taskId]);
  }
}

const isTestCmd = (c) => /\b(npm (run )?test|pytest|node --test|npx (jest|vitest|mocha))\b/.test(c);

/** Execute one tool call. Returns a JSON-serialisable result for the model. */
async function executeTool(ctx, name, args) {
  const ws = ctx.project.workspace_id;
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return { error: `Unknown tool ${name}` };
  if (name === 'finish') return { ok: true };

  // ---------- permission resolution ----------
  let permKey = tool.perm; let needsNetwork = false; let dangerous = false; let argvs = null;
  if (name === 'run_command') {
    try { const c = await executor.classify(ws, args.command); argvs = c.argv; needsNetwork = c.needsNetwork; dangerous = c.dangerous; }
    catch (e) { return { error: e.message, hint: 'Command rejected by sandbox policy. Use a single allowlisted command or && chain, no pipes/redirects.' }; }
    permKey = permissionForCommand(argvs);
    if (argvs.some((a) => a[0] === 'rm')) permKey = 'file_delete';
  }
  const perm = ctx.perms[permKey];
  if (!perm || !perm.enabled || perm.level === 'disabled') return { error: `Tool "${permKey}" dinonaktifkan di Settings → Agent → Tools Access` };
  if (perm.workspaceAccess === 'none') return { error: `Tool "${permKey}" tidak memiliki akses workspace` };
  if (perm.workspaceAccess === 'read_only' && ['write_file', 'edit_file', 'delete_file', 'create_directory', 'run_command', 'start_preview'].includes(name)) return { error: `Tool "${permKey}" hanya read-only` };
  const netPerm = ctx.perms.network;
  let network = false; const reasons = [];
  if (needsNetwork) {
    if (!netPerm.enabled || netPerm.level === 'disabled') reasons.push('__nonet');
    else { network = true; if (netPerm.level === 'ask' && !perm.networkAccess) reasons.push('membutuhkan akses jaringan eksternal'); }
  }
  if (perm.level === 'ask') reasons.push(`izin "${perm.label}" diset ke Ask`);
  if (dangerous && perm.level !== 'auto') reasons.push('perintah berisiko');
  const approvalReasons = reasons.filter((r) => r !== '__nonet');

  const call = await db.one(`INSERT INTO agent_tool_calls (run_id, task_id, tool_name, arguments, status, requires_approval)
    VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [ctx.runId, ctx.taskId, name, redactArgs(args), approvalReasons.length ? 'pending' : 'running', approvalReasons.length > 0]);
  ctx.emit('tool_call', { id: call.id, tool: name, args: previewArgs(name, args), permission: permKey, role: ctx.role });

  if (approvalReasons.length) {
    ctx.emit('approval_required', { id: call.id, tool: name, args: previewArgs(name, args), reasons: approvalReasons, role: ctx.role });
    const ok = await waitForApproval(ctx, call.id);
    if (!ok) { await finishCall(call.id, 'rejected', { rejected: true }, 0); ctx.emit('tool_result', { id: call.id, tool: name, ok: false, summary: 'Ditolak pengguna' }); return { error: 'User rejected this action. Choose a different approach or ask the user.' }; }
    await db.query(`UPDATE agent_tool_calls SET status='running', approved_by=$2 WHERE id=$1`, [call.id, ctx.userId]);
  }
  if (reasons.includes('__nonet')) ctx.emit('log', { level: 'warn', text: 'Network Access dinonaktifkan: perintah dijalankan tanpa internet.' });

  const t0 = Date.now(); let result; let ok = true;
  try {
    switch (name) {
      case 'list_files': {
        const t = await executor.tree(ws);
        result = { files: t.entries.map((e) => (e.type === 'dir' ? e.path + '/' + (e.ignored ? ' (ignored)' : '') : `${e.path} (${e.size}b)`)), truncated: t.truncated };
        break;
      }
      case 'read_file': {
        const f = await executor.read(ws, args.path);
        result = f.binary ? { path: f.path, binary: true, size: f.size } : { path: f.path, content: f.content.length > ctx.maxFileChars ? f.content.slice(0, ctx.maxFileChars) + '\n...[truncated]' : f.content };
        break;
      }
      case 'write_file': {
        const r = await executor.write(ws, args.path, args.content ?? '');
        if (r.created) ctx.changes.created.add(r.path);
        else if (!ctx.changes.created.has(r.path)) ctx.changes.modified.add(r.path);
        result = { ok: true, path: r.path, bytes: r.size, created: r.created };
        break;
      }
      case 'edit_file': {
        const r = await executor.edit(ws, args.path, args.old_string, args.new_string, args.replace_all);
        if (!ctx.changes.created.has(r.path)) ctx.changes.modified.add(r.path);
        result = { ok: true, ...r };
        break;
      }
      case 'delete_file': {
        const r = await executor.remove(ws, args.path);
        ctx.changes.deleted.add(r.path); ctx.changes.created.delete(r.path); ctx.changes.modified.delete(r.path);
        result = r; break;
      }
      case 'create_directory': result = await executor.mkdir(ws, args.path); break;
      case 'search_files': result = { matches: await executor.search(ws, args.query) }; break;
      case 'run_command': {
        const lim = ctx.settings.execution_limits || {};
        const r = await executor.exec(ws, { command: args.command, cwd: args.cwd || '.', network, timeoutMs: Math.min(perm.timeoutMs, lim.timeoutMs || perm.timeoutMs), memoryMb: lim.memoryMb || 2048, cpuSeconds: lim.cpuSeconds || 120 }, ctx.signal);
        ok = r.exitCode === 0;
        if (isTestCmd(args.command)) ctx.testStatus = ok ? 'passed' : 'failed';
        if (!ok) ctx.errors++;
        await logTerminal(ctx, r);
        ctx.emit('terminal', { command: r.command, exitCode: r.exitCode, stdout: tail(r.stdout, 6000), stderr: tail(r.stderr, 6000), durationMs: r.durationMs, role: ctx.role });
        result = { exitCode: r.exitCode, stdout: tail(r.stdout, 8000), stderr: tail(r.stderr, 8000), timedOut: r.timedOut, network: r.network };
        // workspace may have changed through commands: refresh tracked state lazily via finish snapshot
        break;
      }
      case 'start_preview': {
        const p = await executor.startProc(ws, args.command);
        await sleep(2500);
        const logs = await executor.procLogs(ws, p.pid, 0);
        ctx.preview = { pid: p.pid, port: p.port };
        ctx.emit('preview', { pid: p.pid, url: `/p/${require('../routes/preview').sign({ p: ctx.project.id, u: ctx.userId })}/proc/${p.pid}/`, status: logs.status });
        result = { pid: p.pid, status: logs.status, exitCode: logs.exitCode, logs: tail(logs.logs.map((l) => l.text).join(''), 3000) };
        ok = logs.status === 'running';
        break;
      }
      case 'web_research': {
        result = await webResearch(ctx, args.query);
        break;
      }
      default: result = { error: 'not implemented' }; ok = false;
    }
  } catch (e) {
    ok = false; ctx.errors++;
    result = { error: e.message };
  }
  await finishCall(call.id, ok ? 'success' : 'error', result, Date.now() - t0);
  ctx.emit('tool_result', { id: call.id, tool: name, ok, summary: summarize(name, result), role: ctx.role });
  if (['write_file', 'edit_file', 'delete_file', 'create_directory', 'run_command'].includes(name)) ctx.emit('fs_changed', {});
  return result;
}

async function webResearch(ctx, query) {
  const model = ctx.models?.find((m) => m.supportsBrowserSearch && m.available !== false && m.enabled)?.modelId || 'openai/gpt-oss-20b';
  const t0 = Date.now();
  try {
    const r = await groq.complete(ctx.groqKey, { model, messages: [{ role: 'user', content: `Research this and answer concisely with source URLs: ${query}` }], tools: [{ type: 'browser_search' }], tool_choice: 'required', temperature: 0.2 }, ctx.signal);
    await groq.recordUsage(ctx.userId, { model, endpoint: 'web_research', usage: r.usage, latencyMs: Date.now() - t0 });
    return { model, answer: r.choices?.[0]?.message?.content || '' };
  } catch (e) {
    await groq.recordUsage(ctx.userId, { model, endpoint: 'web_research', latencyMs: Date.now() - t0, success: false, error: e.message, statusCode: e.status });
    throw e;
  }
}

async function finishCall(id, status, result, ms) {
  await db.query('UPDATE agent_tool_calls SET status=$2, result=$3, duration_ms=$4 WHERE id=$1', [id, status, truncateJson(result), ms]);
}
async function logTerminal(ctx, r) {
  try {
    let term = await db.one('SELECT id FROM terminals WHERE project_id=$1 ORDER BY created_at LIMIT 1', [ctx.project.id]);
    if (!term) term = await db.one(`INSERT INTO terminals (user_id, project_id, name) VALUES ($1,$2,'Agent Terminal') RETURNING id`, [ctx.userId, ctx.project.id]);
    await db.query(`INSERT INTO terminal_logs (terminal_id, source, command, exit_code, stdout, stderr, duration_ms, sandboxed) VALUES ($1,'agent',$2,$3,$4,$5,$6,$7)`,
      [term.id, r.command, r.exitCode, tail(r.stdout, 20000), tail(r.stderr, 20000), r.durationMs, r.sandbox === 'bwrap']);
  } catch (e) { console.error('[terminal log]', e.message); }
}
const tail = (s, n) => (s && s.length > n ? '...[truncated]\n' + s.slice(-n) : s || '');
function previewArgs(name, a) {
  if (name === 'write_file') return { path: a.path, bytes: (a.content || '').length, preview: (a.content || '').slice(0, 400) };
  if (name === 'edit_file') return { path: a.path, old: (a.old_string || '').slice(0, 200), new: (a.new_string || '').slice(0, 200) };
  return a;
}
function redactArgs(a) { const c = { ...a }; if (typeof c.content === 'string' && c.content.length > 20000) c.content = c.content.slice(0, 20000) + '...[truncated]'; return c; }
function truncateJson(o) { const s = JSON.stringify(o ?? null); return s.length > 50000 ? { truncated: true, preview: s.slice(0, 50000) } : o; }
function summarize(name, r) {
  if (r?.error) return 'Error: ' + String(r.error).slice(0, 300);
  switch (name) {
    case 'list_files': return `${r.files.length} entri`;
    case 'read_file': return `${r.path} dibaca`;
    case 'write_file': return `${r.created ? 'Dibuat' : 'Ditulis ulang'} ${r.path} (${r.bytes} bytes)`;
    case 'edit_file': return `Diedit ${r.path}`;
    case 'delete_file': return `Dihapus ${r.path}`;
    case 'run_command': return `exit ${r.exitCode}${r.timedOut ? ' (timeout)' : ''}`;
    case 'search_files': return `${r.matches.length} hasil`;
    case 'start_preview': return `Preview ${r.status}`;
    case 'web_research': return `Riset selesai (${r.model})`;
    default: return 'OK';
  }
}

module.exports = { TOOLS, toolDefs, executeTool };
