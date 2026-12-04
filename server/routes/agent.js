'use strict';
const express = require('express');
const db = require('../db/pool');
const { ah, validate, HttpError, assertUuid } = require('../lib/http');
const { openSse } = require('../lib/sse');
const { audit, notify } = require('../lib/audit');
const { runCodingTask } = require('../services/agent');
const { runMultiAgent } = require('../services/multiAgent');
const projects = require('../services/projects');
const opencode = require('../services/opencode');
const groq = require('../services/groq');
const { getPermissions } = require('../services/permissions');
const { executor } = require('../services/executorClient');
const { getModels, route } = require('../services/models');
const { rateLimit } = require('../middleware/rateLimit');

const r = express.Router();
const agentLimiter = rateLimit({ windowMs: 60000, max: 10, name: 'agent' });
const GROQ_VISION_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

async function analyzeImagesForAgent(userId, imgs, userPrompt, signal) {
  if (!imgs.length) return '';
  try {
    const keyInfo = await groq.getGroqKey(userId);
    const { models } = await getModels(userId, { key: keyInfo.key });
    const rt = route({ prompt: userPrompt, mode: 'chat', models, needVision: true });
    if (!rt) return imgs.map((a) => `[Screenshot terlampir: ${a.filename} — model vision tidak tersedia]`).join('\n');
    const resp = await groq.complete(keyInfo.key, {
      model: rt.model,
      temperature: 0.2,
      max_completion_tokens: 1500,
      messages: [
        { role: 'system', content: 'Analyze the attached screenshot(s) accurately for a coding agent. Extract any error messages, stack traces, UI layout issues, filenames, and visible text verbatim.' },
        { role: 'user', content: [{ type: 'text', text: userPrompt || 'Describe what is shown in these screenshot(s).' }, ...imgs.slice(-5).map((a) => ({ type: 'image_url', image_url: { url: a.data_url } }))] },
      ],
    }, signal);
    const text = resp.choices?.[0]?.message?.content?.trim();
    return text ? `\n\n--- Analisis Screenshot (${imgs.map((a) => a.filename).join(', ')}) ---\n${text}` : '';
  } catch (e) {
    return `\n\n[Screenshot terlampir: ${imgs.map((a) => a.filename).join(', ')} (analisis gagal: ${e.message})]`;
  }
}

/**
 * POST /api/agent/run  (SSE)
 * body: { prompt, projectId?, projectName?, conversationId?, mode: 'agent'|'computer'|'multi'|'opencode', model?, opencodeModel? }
 */
r.post('/run', agentLimiter, ah(async (req, res) => {
  const b = validate(req.body, {
    prompt: { type: 'string', required: true, min: 1, max: 20000 }, projectId: { type: 'string' }, projectName: { type: 'string', max: 120 },
    conversationId: { type: 'string' }, mode: { type: 'string', enum: ['agent', 'computer', 'multi', 'opencode'], default: 'agent' },
    model: { type: 'string', max: 200, default: 'auto' }, opencodeModel: { type: 'string', max: 200 },
    attachmentIds: { type: 'array', max: 10, default: [] },
  });
  const attIds = b.attachmentIds.filter((x) => /^[0-9a-f-]{36}$/i.test(x));
  let project;
  if (b.projectId) { project = await projects.getProject(req.user.id, assertUuid(b.projectId)); await projects.ensureWorkspace(project); }
  else project = await projects.createProject(req.user.id, { name: b.projectName || b.prompt.replace(/\s+/g, ' ').slice(0, 60), source: 'agent' });
  if (b.conversationId) {
    assertUuid(b.conversationId);
    const c = await db.one('SELECT id FROM conversations WHERE id=$1 AND user_id=$2', [b.conversationId, req.user.id]);
    if (!c) throw new HttpError(404, 'Percakapan tidak ditemukan');
    await db.query('UPDATE conversations SET project_id=$2, updated_at=now() WHERE id=$1', [c.id, project.id]);
    const msg = await db.one(`INSERT INTO messages (conversation_id, role, content, metadata) VALUES ($1,'user',$2,$3) RETURNING id`, [c.id, b.prompt, { mode: b.mode, projectId: project.id }]);
    if (attIds.length) await db.query('UPDATE message_attachments SET message_id=$1 WHERE id = ANY($2::uuid[]) AND user_id=$3 AND message_id IS NULL', [msg.id, attIds, req.user.id]);
  }
  await audit(req, 'agent.run', { targetType: 'project', targetId: project.id, details: { mode: b.mode } });

  const sse = openSse(res);
  const ac = new AbortController();
  res.on('close', () => ac.abort());
  const emit = (event, data) => sse.send(event, data);
  emit('project', { id: project.id, name: project.name });

  let agentPrompt = b.prompt;
  if (attIds.length) {
    const atts = await db.many('SELECT filename, mime_type, text_content, data_url FROM message_attachments WHERE id = ANY($1::uuid[]) AND user_id=$2 ORDER BY created_at', [attIds, req.user.id]);
    for (const a of atts.filter((x) => !x.data_url && x.text_content)) {
      agentPrompt += `\n\n--- Attachment: ${a.filename} ---\n${a.text_content.slice(0, 30000)}`;
    }
    const imgs = atts.filter((x) => x.data_url && GROQ_VISION_MIMES.has(x.mime_type));
    if (imgs.length) {
      emit('log', { level: 'info', text: `Menganalisis ${imgs.length} screenshot dengan model vision…` });
      agentPrompt += await analyzeImagesForAgent(req.user.id, imgs, b.prompt, ac.signal);
    }
  }

  let summary = null;
  if (b.mode === 'opencode') {
    const h = await opencode.health();
    if (h.available) summary = await runOpenCode({ req, project, prompt: agentPrompt, ocModel: b.opencodeModel, emit, signal: ac.signal });
    else {
      emit('log', { level: 'warn', text: `OpenCode tidak tersedia (${h.error || 'offline'}). Fallback ke DEPAI internal agent (Groq).` });
      summary = await runCodingTask({ user: req.user, project, prompt: agentPrompt, model: b.model, emit, signal: ac.signal, conversationId: b.conversationId });
    }
  } else if (b.mode === 'multi') {
    summary = await runMultiAgent({ user: req.user, project, prompt: agentPrompt, model: b.model, emit, signal: ac.signal, conversationId: b.conversationId });
  } else {
    summary = await runCodingTask({ user: req.user, project, prompt: agentPrompt, model: b.model, emit, signal: ac.signal, conversationId: b.conversationId, kind: b.mode === 'computer' ? 'computer' : 'coding' });
  }
  if (summary && b.conversationId) {
    await db.query(`INSERT INTO messages (conversation_id, role, content, model, metadata) VALUES ($1,'assistant',$2,$3,$4)`,
      [b.conversationId, summary.summary || 'Selesai', summary.model || null, { projectCompleted: summary }]);
  }
  const ns = summary ? (await db.one('SELECT notifications FROM user_settings WHERE user_id=$1', [req.user.id]))?.notifications : null;
  if (summary && ns?.agentDone !== false) await notify(req.user.id, `Project ${project.name}: ${summary.status}`, `${summary.filesCreated} file dibuat, ${summary.filesModified} diubah, testing: ${summary.testStatus}`, { type: summary.status === 'completed' ? 'success' : 'warning', link: `/app#/projects/${project.id}` });
  sse.end();
}));

/** Run a task through an external OpenCode server, streaming its events. */
async function runOpenCode({ req, project, prompt, ocModel, emit, signal }) {
  const task = await db.one(`INSERT INTO agent_tasks (user_id, project_id, kind, prompt, status, started_at) VALUES ($1,$2,'opencode',$3,'running',now()) RETURNING *`, [req.user.id, project.id, prompt]);
  emit('task', { id: task.id, projectId: project.id, engine: 'opencode' });
  const run = await db.one(`INSERT INTO agent_runs (task_id, agent_role, status, input, started_at) VALUES ($1,'opencode','running',$2,now()) RETURNING id`, [task.id, prompt]);
  const dir = opencode.dirFor(project.workspace_id);
  let providerID = 'groq'; let modelID = 'openai/gpt-oss-120b';
  if (ocModel && ocModel.includes('/')) { const i = ocModel.indexOf('/'); providerID = ocModel.slice(0, i); modelID = ocModel.slice(i + 1); }
  const before = new Map((await executor.snapshot(project.workspace_id)).map((f) => [f.path, f.sha256]));
  try {
    if (providerID === 'groq') { const k = await groq.getGroqKey(req.user.id); await opencode.setProviderKey('groq', k.key); }
    const perms = await getPermissions(req.user.id);
    const s = await opencode.createSession(dir, { title: prompt, perms });
    const os = await db.one(`INSERT INTO opencode_sessions (user_id, project_id, task_id, opencode_session_id, provider_id, model_id, directory, status) VALUES ($1,$2,$3,$4,$5,$6,$7,'busy') RETURNING id`,
      [req.user.id, project.id, task.id, s.id, providerID, modelID, dir]);
    emit('agent', { role: 'opencode', status: 'running', model: `${providerID}/${modelID}`, sessionId: s.id });
    emit('model', { model: `${providerID}/${modelID}`, reason: 'OpenCode engine' });
    const streamP = opencode.streamSession(dir, s.id, { signal, onEvent: (ev) => {
      const p = ev.properties || {};
      if (ev.type === 'message.part.updated') {
        const part = p.part || {};
        if (part.type === 'text' && p.delta === undefined) emit('opencode_text', { id: part.id, text: part.text });
        else if (part.type === 'tool') emit('tool_call', { id: part.id, tool: part.tool, args: part.state?.input || {}, status: part.state?.status, role: 'opencode', summary: part.state?.title });
        else if (part.type === 'step-finish') emit('log', { level: 'info', text: `OpenCode step selesai (tokens: ${part.tokens?.output ?? '-'})` });
      } else if (ev.type === 'session.status') emit('opencode_status', p.status);
      else if (ev.type?.startsWith('permission')) emit('opencode_permission', { ...p, directory: undefined });
      else if (ev.type === 'session.diff') emit('fs_changed', {});
    } });
    await new Promise((r) => setTimeout(r, 300));
    await opencode.promptAsync(dir, s.id, { providerID, modelID, text: prompt });
    signal.addEventListener('abort', () => opencode.abort(dir, s.id).catch(() => {}), { once: true });
    const text = await streamP;
    // compute file changes
    const after = await executor.snapshot(project.workspace_id);
    const changes = { created: new Set(), modified: new Set(), deleted: new Set() };
    for (const f of after) { const o = before.get(f.path); if (o === undefined) changes.created.add(f.path); else if (o !== f.sha256) changes.modified.add(f.path); }
    for (const p of before.keys()) if (!after.some((f) => f.path === p)) changes.deleted.add(p);
    const fresh = await projects.getProject(req.user.id, project.id);
    const ver = await projects.saveVersion(fresh, { message: `OpenCode: ${prompt.slice(0, 120)}`, createdBy: 'agent', taskId: task.id, changes });
    await db.query(`UPDATE opencode_sessions SET status='idle', last_output=$2 WHERE id=$1`, [os.id, text?.slice(0, 20000)]);
    const summary = { taskId: task.id, projectId: project.id, projectName: project.name, status: 'completed', engine: 'opencode', filesCreated: changes.created.size, filesModified: changes.modified.size, filesDeleted: changes.deleted.size,
      created: [...changes.created], modified: [...changes.modified], deleted: [...changes.deleted], errors: 0, testStatus: 'not_run', tree: after.map((f) => f.path), version: ver.version, summary: text, downloadUrl: `/api/projects/${project.id}/export`, model: `${providerID}/${modelID}` };
    await db.query(`UPDATE agent_runs SET status='completed', output=$2, finished_at=now(), progress=100 WHERE id=$1`, [run.id, text?.slice(0, 50000)]);
    await db.query(`UPDATE agent_tasks SET status='completed', summary=$2, finished_at=now() WHERE id=$1`, [task.id, summary]);
    emit('agent', { role: 'opencode', status: 'completed' });
    emit('done', summary);
    return summary;
  } catch (e) {
    await db.query(`UPDATE agent_runs SET status='failed', error=$2, finished_at=now() WHERE id=$1`, [run.id, e.message]);
    await db.query(`UPDATE agent_tasks SET status=$2, summary=$3, finished_at=now() WHERE id=$1`, [task.id, signal.aborted ? 'cancelled' : 'failed', { error: e.message }]);
    emit('error', { message: e.message, cancelled: signal.aborted });
    return null;
  }
}

/** Approve / reject a pending tool call (works across instances: the agent polls the DB). */
r.post('/tool-calls/:id/decision', ah(async (req, res) => {
  assertUuid(req.params.id);
  const b = validate(req.body, { approve: { type: 'boolean', required: true } });
  const row = await db.one(`UPDATE agent_tool_calls c SET status=$3 FROM agent_tasks t
    WHERE c.id=$1 AND c.task_id=t.id AND t.user_id=$2 AND c.status='pending' RETURNING c.id, c.tool_name`, [req.params.id, req.user.id, b.approve ? 'approved' : 'rejected']);
  if (!row) throw new HttpError(404, 'Permintaan approval tidak ditemukan atau sudah diputuskan');
  await audit(req, b.approve ? 'agent.tool_approved' : 'agent.tool_rejected', { targetType: 'tool_call', targetId: row.id, details: { tool: row.tool_name } });
  res.json({ ok: true });
}));

/** Stop an agent task. */
r.post('/tasks/:id/cancel', ah(async (req, res) => {
  assertUuid(req.params.id);
  const t = await db.one(`UPDATE agent_tasks SET status='cancelled', finished_at=now() WHERE id=$1 AND user_id=$2 AND status IN ('pending','running','waiting_approval') RETURNING id`, [req.params.id, req.user.id]);
  await db.query(`UPDATE agent_tool_calls SET status='rejected' WHERE task_id=$1 AND status='pending'`, [req.params.id]);
  res.json({ ok: !!t });
}));

r.get('/tasks', ah(async (req, res) => {
  res.json(await db.many(`SELECT t.id, t.kind, t.prompt, t.status, t.created_at, t.finished_at, t.project_id, p.name AS project_name, t.summary->>'testStatus' AS test_status
    FROM agent_tasks t LEFT JOIN projects p ON p.id=t.project_id WHERE t.user_id=$1 ORDER BY t.created_at DESC LIMIT 100`, [req.user.id]));
}));
r.get('/tasks/:id', ah(async (req, res) => {
  assertUuid(req.params.id);
  const t = await db.one('SELECT * FROM agent_tasks WHERE id=$1 AND user_id=$2', [req.params.id, req.user.id]);
  if (!t) throw new HttpError(404, 'Task tidak ditemukan');
  const runs = await db.many('SELECT id, agent_role, model, status, iteration, progress, output, error, started_at, finished_at FROM agent_runs WHERE task_id=$1 ORDER BY created_at', [t.id]);
  const calls = await db.many('SELECT id, run_id, tool_name, arguments, status, requires_approval, duration_ms, created_at FROM agent_tool_calls WHERE task_id=$1 ORDER BY created_at', [t.id]);
  res.json({ ...t, runs, toolCalls: calls });
}));

module.exports = r;
