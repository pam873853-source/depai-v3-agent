'use strict';
/**
 * Multi-Agent Orchestrator — agents run in a coordinated sequence (never all at once):
 *   Planner → (Research if needed) → Coder → Tester ⇄ Debugger (bounded) → Reviewer → Documenter
 * The orchestrator passes each agent's output to the next and decides branching.
 */
const db = require('../db/pool');
const groq = require('./groq');
const { runLoop, buildContext, createTask, finalize, BASE_SYSTEM, startRun, endRun } = require('./agent');
const { config } = require('../config');

const ROLES = {
  planner: 'Planner Agent — membuat rencana',
  researcher: 'Research Agent — mencari informasi',
  coder: 'Coding Agent — menulis kode',
  tester: 'Testing Agent — menjalankan testing',
  debugger: 'Debugging Agent — memperbaiki error',
  reviewer: 'Review Agent — memeriksa kualitas kode',
  documenter: 'Documentation Agent — membuat dokumentasi',
};

async function plan(ctx, prompt) {
  const run = await startRun(ctx.taskId, 'planner', ctx.model, prompt);
  ctx.emit('agent', { role: 'planner', status: 'running', runId: run.id, model: ctx.model });
  const t0 = Date.now();
  try {
    const r = await groq.complete(ctx.groqKey, {
      model: ctx.model, temperature: 0.2, response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: 'You are the Planner Agent. Output ONLY JSON: {"goal": string, "needs_research": boolean, "research_query": string|null, "steps": [{"title": string, "detail": string}], "test_strategy": string}. Max 8 steps. Use the user\'s language for titles.' },
        { role: 'user', content: prompt },
      ],
    }, ctx.signal);
    await groq.recordUsage(ctx.userId, { model: ctx.model, endpoint: 'agent:planner', usage: r.usage, latencyMs: Date.now() - t0 });
    let p; try { p = JSON.parse(r.choices[0].message.content); } catch { p = { goal: prompt, steps: [{ title: 'Implementasi', detail: prompt }], needs_research: false }; }
    p.steps = Array.isArray(p.steps) ? p.steps.slice(0, 8) : [];
    await db.query('UPDATE agent_tasks SET plan=$2 WHERE id=$1', [ctx.taskId, JSON.stringify(p.steps)]);
    await endRun(run.id, { status: 'completed', output: JSON.stringify(p), iteration: 1 });
    ctx.emit('plan', p);
    ctx.emit('agent', { role: 'planner', status: 'completed', runId: run.id, output: p.goal });
    return p;
  } catch (e) {
    await endRun(run.id, { status: 'failed', error: e.message });
    ctx.emit('agent', { role: 'planner', status: 'failed', runId: run.id, error: e.message });
    throw e;
  }
}

async function runMultiAgent({ user, project, prompt, model, emit, signal, conversationId }) {
  const settings = await db.one('SELECT agent_behavior FROM user_settings WHERE user_id=$1', [user.id]);
  const maxIterations = Math.min(settings?.agent_behavior?.maxIterations || 15, config.limits.agentMaxIterations);
  const task = await createTask({ userId: user.id, conversationId, projectId: project.id, kind: 'multi_agent', prompt, maxIterations });
  emit('task', { id: task.id, projectId: project.id, roles: ROLES, maxIterations });
  let ctx;
  try {
    ctx = await buildContext({ user, task, project, emit, signal, model });
    emit('model', { model: ctx.model, reason: ctx.routeInfo?.reason || 'Dipilih manual' });

    const p = await plan(ctx, `Project "${project.name}". Request: ${prompt}`);
    const planText = p.steps.map((s, i) => `${i + 1}. ${s.title}: ${s.detail}`).join('\n');

    let research = '';
    if (p.needs_research && p.research_query && ctx.perms.web_research?.enabled && ctx.perms.web_research.level !== 'disabled') {
      const r = await runLoop(ctx, { role: 'researcher', system: 'You are the Research Agent. Use web_research (1-2 calls max), then call finish with a concise factual brief (versions, API usage, gotchas) with source URLs.', prompt: p.research_query, maxIterations: 4, allowedTools: ['web_research', 'finish'] });
      research = r.text;
    }

    const coder = await runLoop(ctx, { role: 'coder', system: BASE_SYSTEM + '\nYou are the Coding Agent. Implement the plan completely. Do a quick self-check (syntax check / run) before finishing.',
      prompt: `Request: ${prompt}\n\nPlan:\n${planText}\n${research ? `\nResearch brief:\n${research}\n` : ''}`, maxIterations });

    // Tester ⇄ Debugger loop (bounded)
    let testReport = ''; let rounds = 0;
    for (; rounds < 3; rounds++) {
      const tester = await runLoop(ctx, { role: 'tester', system: BASE_SYSTEM + '\nYou are the Testing Agent. Inspect the project, add minimal automated tests if none exist (node:test / pytest), run them, and call finish with tests_passed=true/false and the failing output summary. Do NOT fix application code.',
        prompt: `Test strategy: ${p.test_strategy || 'run available tests / smoke test'}\nCoder summary: ${coder.text}`, maxIterations: Math.min(10, maxIterations) });
      testReport = tester.text;
      if (ctx.testStatus !== 'failed') break;
      await runLoop(ctx, { role: 'debugger', system: BASE_SYSTEM + '\nYou are the Debugging Agent. Read the failing test output, locate root causes, fix the code, re-run the failing tests, then finish.',
        prompt: `Failing test report:\n${testReport}`, maxIterations: Math.min(12, maxIterations) });
      if (ctx.testStatus === 'passed') break;
    }

    const reviewer = await runLoop(ctx, { role: 'reviewer', system: 'You are the Review Agent. Read the changed files and review code quality, security (secrets, injection, XSS, path traversal) and correctness. You may make small safe fixes with edit_file. Finish with a short review (bullet points) in the user\'s language.',
      prompt: `Files created: ${[...ctx.changes.created].join(', ') || '-'}\nFiles modified: ${[...ctx.changes.modified].join(', ') || '-'}`, maxIterations: 8,
      allowedTools: ['list_files', 'read_file', 'search_files', 'edit_file', 'finish'] });

    await runLoop(ctx, { role: 'documenter', system: 'You are the Documentation Agent. Create or update README.md (overview, features, setup, run, test, env vars, structure). Read files first. Then finish.',
      prompt: `Project "${project.name}". Request: ${prompt}\nPlan:\n${planText}`, maxIterations: 6, allowedTools: ['list_files', 'read_file', 'write_file', 'edit_file', 'finish'] });

    const text = `${coder.text}\n\n**Testing:** ${testReport || '-'}\n\n**Review:**\n${reviewer.text}`;
    const summary = await finalize(ctx, task, { text, status: 'completed' });
    summary.plan = p; summary.debugRounds = rounds;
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

module.exports = { runMultiAgent, ROLES };
