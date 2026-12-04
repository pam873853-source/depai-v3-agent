'use strict';
/**
 * DEPAI Agent Loop:
 * Analyze → Inspect workspace → Plan → Execute tools → Read results → Detect/fix errors → Test → Verify → Summarize → ZIP
 * Bounded by a configurable max-iteration cap.
 */
const db = require('../db/pool');
const groq = require('./groq');
const { toolDefs, executeTool } = require('./toolRegistry');
const { getPermissions } = require('./permissions');
const { getModels, route } = require('./models');
const projects = require('./projects');
const { executor } = require('./executorClient');
const { config } = require('../config');

const BASE_SYSTEM = `You are DEPAI, an autonomous senior software engineer working inside an isolated Linux sandbox workspace (mounted at /workspace).
You act ONLY through the provided tools. Rules:
- Always inspect first (list_files, read_file) before editing an existing project.
- Write COMPLETE, working files (no placeholders, no "TODO: implement"). Prefer edit_file for small changes in big files.
- After writing code, verify it: run it, run tests (npm test / node --test / pytest) or at least a syntax check (node --check file.js).
- If a command fails, read the error, open the related file, fix the root cause and re-run. Do not give up after one failure.
- Commands run without a shell: no pipes, redirects, globs or env-var syntax. Use "&&" to chain. Never start servers with run_command; use start_preview.
- npm install / pip install need network access, which may require user approval.
- Never write secrets or API keys into files. Use .env.example with placeholder values.
- When everything is done and verified, call the finish tool with a concise summary (in the user's language).`;

async function createTask({ userId, conversationId, projectId, kind, prompt, maxIterations }) {
  return db.one(`INSERT INTO agent_tasks (user_id, conversation_id, project_id, kind, prompt, status, max_iterations, started_at)
    VALUES ($1,$2,$3,$4,$5,'running',$6, now()) RETURNING *`, [userId, conversationId || null, projectId || null, kind, prompt, maxIterations]);
}
async function startRun(taskId, role, model, input) {
  return db.one(`INSERT INTO agent_runs (task_id, agent_role, model, status, input, started_at) VALUES ($1,$2,$3,'running',$4, now()) RETURNING *`, [taskId, role, model, input?.slice(0, 20000)]);
}
async function endRun(runId, { status, output, error, iteration, progress = 100 }) {
  await db.query(`UPDATE agent_runs SET status=$2, output=$3, error=$4, iteration=$5, progress=$6, finished_at=now() WHERE id=$1`, [runId, status, output?.slice(0, 50000) || null, error || null, iteration || 0, progress]);
}

/** Build the shared execution context for a task. */
async function buildContext({ user, task, project, emit, signal, model }) {
  const [perms, settings, keyInfo] = await Promise.all([
    getPermissions(user.id),
    db.one('SELECT * FROM user_settings WHERE user_id=$1', [user.id]),
    groq.getGroqKey(user.id),
  ]);
  if (settings && settings.computer_mode === false && task.kind === 'computer') throw Object.assign(new Error('Computer Mode dinonaktifkan di Settings → Agent'), { status: 403 });
  const { models } = await getModels(user.id, { key: keyInfo.key });
  let chosen = model; let routeInfo = null;
  if ((!chosen || chosen === 'auto') && settings?.auto_model_router === false && settings?.default_model && models.some((m) => m.modelId === settings.default_model && m.enabled && m.supportsTools && m.available !== false)) {
    chosen = settings.default_model; routeInfo = { model: chosen, reason: 'Default model (Auto Router dimatikan di Settings)' };
  }
  if (!chosen || chosen === 'auto') {
    routeInfo = route({ prompt: task.prompt, mode: 'agent', models, needTools: true });
    if (!routeInfo) throw Object.assign(new Error('Tidak ada model dengan dukungan tool calling yang tersedia'), { status: 400 });
    chosen = routeInfo.model;
  } else {
    const m = models.find((x) => x.modelId === chosen);
    if (m && !m.supportsTools) throw Object.assign(new Error(`Model ${chosen} tidak mendukung tool calling; pilih model lain untuk agent`), { status: 400 });
  }
  return {
    user, userId: user.id, taskId: task.id, project, perms, settings, models, groqKey: keyInfo.key, model: chosen, routeInfo,
    emit, signal, changes: { created: new Set(), modified: new Set(), deleted: new Set() }, errors: 0, testStatus: 'not_run',
    maxFileChars: settings?.context_settings?.maxFileChars || 60000,
  };
}

/** One agent role running the tool loop. */
async function runLoop(ctx, { role = 'coder', system, prompt, history = [], maxIterations = 15, allowedTools }) {
  const run = await startRun(ctx.taskId, role, ctx.model, prompt);
  ctx.runId = run.id; ctx.role = role;
  ctx.emit('agent', { role, status: 'running', runId: run.id, model: ctx.model });
  const messages = [{ role: 'system', content: system || BASE_SYSTEM }, ...history, { role: 'user', content: prompt }];
  const tools = toolDefs(allowedTools);
  const cap = Math.min(maxIterations, config.limits.agentMaxIterations);
  let finalText = ''; let finished = false; let i = 0; let testsPassed;
  try {
    for (i = 1; i <= cap; i++) {
      if (ctx.signal?.aborted || await isCancelled(ctx.taskId)) throw Object.assign(new Error('Dihentikan oleh pengguna'), { cancelled: true });
      ctx.emit('iteration', { role, iteration: i, max: cap });
      await db.query('UPDATE agent_runs SET iteration=$2, progress=$3 WHERE id=$1', [run.id, i, Math.min(95, Math.round((i / cap) * 100))]);
      const t0 = Date.now(); let resp;
      try {
        resp = await groq.complete(ctx.groqKey, { model: ctx.model, messages, tools, tool_choice: 'auto', temperature: ctx.settings?.agent_behavior?.temperature ?? 0.3, max_completion_tokens: 16384 }, ctx.signal);
        await groq.recordUsage(ctx.userId, { model: ctx.model, endpoint: `agent:${role}`, usage: resp.usage, latencyMs: Date.now() - t0, toolCalls: resp.choices?.[0]?.message?.tool_calls?.length || 0 });
      } catch (e) {
        await groq.recordUsage(ctx.userId, { model: ctx.model, endpoint: `agent:${role}`, latencyMs: Date.now() - t0, success: false, error: e.message, statusCode: e.status });
        if (/tool_use_failed|Failed to call a function|failed_generation/i.test(e.message) && i < cap) {
          ctx.errors++; ctx.emit('log', { level: 'warn', text: 'Model menghasilkan tool call tidak valid, mencoba lagi…', role });
          messages.push({ role: 'user', content: 'Your previous tool call was malformed. Retry with a valid JSON tool call that matches the schema exactly.' });
          continue;
        }
        throw e;
      }
      const msg = resp.choices?.[0]?.message || {};
      if (msg.content) { ctx.emit('thought', { role, text: msg.content }); finalText = msg.content; }
      const calls = msg.tool_calls || [];
      if (!calls.length) { finished = true; break; }
      messages.push({ role: 'assistant', content: msg.content || '', tool_calls: calls });
      for (const c of calls) {
        let args = {};
        try { args = c.function.arguments ? JSON.parse(c.function.arguments) : {}; }
        catch { messages.push({ role: 'tool', tool_call_id: c.id, content: JSON.stringify({ error: 'Invalid JSON arguments' }) }); continue; }
        if (c.function.name === 'finish') {
          finalText = args.summary || finalText; finished = true;
          if (typeof args.tests_passed === 'boolean') testsPassed = args.tests_passed;
          messages.push({ role: 'tool', tool_call_id: c.id, content: '{"ok":true}' });
          continue;
        }
        const result = await executeTool(ctx, c.function.name, args);
        messages.push({ role: 'tool', tool_call_id: c.id, content: JSON.stringify(result).slice(0, 14000) });
      }
      if (finished) break;
    }
    if (testsPassed !== undefined && ctx.testStatus === 'not_run') ctx.testStatus = testsPassed ? 'passed' : 'failed';
    const status = finished ? 'completed' : 'failed';
    const err = finished ? null : `Mencapai batas maksimal ${cap} iterasi`;
    await endRun(run.id, { status, output: finalText, error: err, iteration: i });
    ctx.emit('agent', { role, status, runId: run.id, output: finalText, error: err });
    return { finished, text: finalText, iterations: i, messages };
  } catch (e) {
    await endRun(run.id, { status: e.cancelled ? 'cancelled' : 'failed', error: e.message, iteration: i });
    ctx.emit('agent', { role, status: e.cancelled ? 'cancelled' : 'failed', runId: run.id, error: e.message });
    throw e;
  }
}
async function isCancelled(taskId) { const t = await db.one('SELECT status FROM agent_tasks WHERE id=$1', [taskId]); return t?.status === 'cancelled'; }

/** Finalize: snapshot version, build PROJECT COMPLETED summary. */
async function finalize(ctx, task, { text, status }) {
  let version = null;
  try { version = await projects.saveVersion(ctx.project, { message: `Agent: ${task.prompt.slice(0, 120)}`, createdBy: 'agent', taskId: task.id, changes: ctx.changes }); }
  catch (e) { ctx.emit('log', { level: 'warn', text: 'Gagal menyimpan versi: ' + e.message }); }
  let tree = [];
  try { tree = (await executor.tree(ctx.project.workspace_id)).entries.filter((e) => !e.path.startsWith('.home')).map((e) => (e.type === 'dir' ? e.path + '/' : e.path)); } catch {}
  const summary = {
    taskId: task.id, projectId: ctx.project.id, projectName: ctx.project.name, status,
    filesCreated: ctx.changes.created.size, filesModified: ctx.changes.modified.size, filesDeleted: ctx.changes.deleted.size,
    created: [...ctx.changes.created], modified: [...ctx.changes.modified], deleted: [...ctx.changes.deleted],
    errors: ctx.errors, testStatus: ctx.testStatus, tree, version: version?.version || null, summary: text,
    downloadUrl: `/api/projects/${ctx.project.id}/export`, model: ctx.model, routeReason: ctx.routeInfo?.reason || null,
    github: null,
  };
  if (status === 'completed') summary.github = await maybeAutoPush(ctx, task).catch((e) => ({ pushed: false, error: e.message }));
  await db.query(`UPDATE agent_tasks SET status=$2, summary=$3, finished_at=now() WHERE id=$1 AND status <> 'cancelled'`, [task.id, status, summary]);
  return summary;
}

/** Auto Push: only when the project's connection has push_mode=auto_push (explicitly enabled by the user), git_push permission on, never to the default branch. */
async function maybeAutoPush(ctx, task) {
  const c = await db.one(`SELECT gc.*, gr.full_name, gr.default_branch FROM github_connections gc JOIN github_repositories gr ON gr.id=gc.repository_id WHERE gc.project_id=$1`, [ctx.project.id]);
  if (!c) return null;
  if (c.push_mode !== 'auto_push') return { pushed: false, repo: c.full_name, branch: c.branch, mode: c.push_mode };
  if (c.branch === c.default_branch) return { pushed: false, repo: c.full_name, branch: c.branch, error: 'Auto Push tidak diizinkan ke branch utama' };
  const perms = await getPermissions(ctx.user.id);
  if (!perms.git_push?.enabled || perms.git_push.level === 'disabled') return { pushed: false, repo: c.full_name, branch: c.branch, error: 'Git Push dinonaktifkan di Settings' };
  const gh = require('./github');
  const a = await gh.account(ctx.user.id);
  const g = (args, extra = {}) => executor.git(ctx.project.workspace_id, { args, network: false, ...extra });
  await g(['add', '-A']);
  const cm = await g(['commit', '-m', `DEPAI Agent: ${task.prompt.slice(0, 100)}`], { authorName: ctx.user.name || 'DEPAI Agent', authorEmail: ctx.user.email });
  if (cm.exitCode !== 0 && !/nothing to commit/.test(cm.stdout)) return { pushed: false, repo: c.full_name, branch: c.branch, error: cm.stderr || cm.stdout };
  const ps = await executor.git(ctx.project.workspace_id, { args: ['push', '-u', 'origin', `HEAD:refs/heads/${c.branch}`], token: a.token, timeoutMs: 180000 });
  if (ps.exitCode !== 0) return { pushed: false, repo: c.full_name, branch: c.branch, error: ps.stderr.slice(-500) };
  await db.query('UPDATE github_connections SET last_synced_at=now() WHERE id=$1', [c.id]);
  ctx.emit('log', { level: 'info', text: `Auto Push → ${c.full_name}@${c.branch}` });
  return { pushed: true, repo: c.full_name, branch: c.branch };
}

/** Single-agent coding task (AI Agent / Computer Mode). */
async function runCodingTask({ user, project, prompt, model, emit, signal, conversationId, kind = 'coding', history = [] }) {
  const maxIterations = Math.min((await db.one('SELECT agent_behavior FROM user_settings WHERE user_id=$1', [user.id]))?.agent_behavior?.maxIterations || 15, config.limits.agentMaxIterations);
  const task = await createTask({ userId: user.id, conversationId, projectId: project.id, kind, prompt, maxIterations });
  emit('task', { id: task.id, projectId: project.id, maxIterations });
  let ctx;
  try {
    ctx = await buildContext({ user, task, project, emit, signal, model });
    emit('model', { model: ctx.model, reason: ctx.routeInfo?.reason || 'Dipilih manual' });
    const res = await runLoop(ctx, { role: kind === 'computer' ? 'orchestrator' : 'coder', prompt: `Project: "${project.name}"\nTask: ${prompt}`, history, maxIterations });
    const summary = await finalize(ctx, task, { text: res.text, status: res.finished ? 'completed' : 'failed' });
    emit('done', summary);
    return summary;
  } catch (e) {
    const cancelled = e.cancelled || signal?.aborted;
    await db.query(`UPDATE agent_tasks SET status=$2, summary=$3, finished_at=now() WHERE id=$1`, [task.id, cancelled ? 'cancelled' : 'failed', { error: e.message }]);
    if (ctx) { try { await finalize(ctx, task, { text: e.message, status: cancelled ? 'cancelled' : 'failed' }); } catch {} }
    emit('error', { message: e.message, cancelled: !!cancelled });
    return null;
  }
}

module.exports = { runCodingTask, runLoop, buildContext, createTask, finalize, BASE_SYSTEM, startRun, endRun };
