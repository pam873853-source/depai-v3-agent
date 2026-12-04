'use strict';
const express = require('express');
const db = require('../db/pool');
const { ah, validate, HttpError, assertUuid } = require('../lib/http');
const { audit } = require('../lib/audit');
const { encrypt, hint } = require('../lib/crypto');
const groq = require('../services/groq');
const { getModels, route, liveCache } = require('../services/models');
const { openSse } = require('../lib/sse');
const { rateLimit } = require('../middleware/rateLimit');

const r = express.Router();

// ---- API keys (write-only: never returned in plaintext) ----
r.get('/keys', ah(async (req, res) => {
  res.json(await db.many(`SELECT id, provider, label, key_hint, is_active, last_used_at, last_error, created_at FROM api_keys WHERE user_id=$1 AND deleted_at IS NULL ORDER BY created_at DESC`, [req.user.id]));
}));
r.post('/keys', ah(async (req, res) => {
  const b = validate(req.body, { provider: { type: 'string', enum: ['groq'], default: 'groq' }, label: { type: 'string', max: 60, default: 'default' }, key: { type: 'string', required: true, min: 10, max: 400 }, verify: { type: 'boolean', default: true } });
  let models = null;
  if (b.verify) {
    try { models = (await groq.listModels(b.key)).length; }
    catch (e) { throw new HttpError(400, 'API key ditolak oleh Groq: ' + e.message); }
  }
  const row = await db.tx(async (t) => {
    await t.query(`UPDATE api_keys SET deleted_at=now(), is_active=false WHERE user_id=$1 AND provider=$2 AND label=$3 AND deleted_at IS NULL`, [req.user.id, b.provider, b.label]);
    return t.one(`INSERT INTO api_keys (user_id, provider, label, encrypted_key, key_hint) VALUES ($1,$2,$3,$4,$5) RETURNING id, provider, label, key_hint, is_active, created_at`, [req.user.id, b.provider, b.label, encrypt(b.key), hint(b.key)]);
  });
  liveCache.clear();
  await audit(req, 'api_key.create', { targetType: 'api_key', targetId: row.id, details: { provider: b.provider, label: b.label } });
  res.status(201).json({ ...row, verifiedModels: models });
}));
r.patch('/keys/:id', ah(async (req, res) => {
  assertUuid(req.params.id);
  const b = validate(req.body, { isActive: { type: 'boolean', required: true } });
  const row = await db.one('UPDATE api_keys SET is_active=$3 WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL RETURNING id, is_active', [req.params.id, req.user.id, b.isActive]);
  if (!row) throw new HttpError(404, 'Key tidak ditemukan');
  res.json(row);
}));
r.delete('/keys/:id', ah(async (req, res) => {
  assertUuid(req.params.id);
  await db.query('UPDATE api_keys SET deleted_at=now(), is_active=false, encrypted_key=$3 WHERE id=$1 AND user_id=$2', [req.params.id, req.user.id, 'revoked']);
  liveCache.clear();
  await audit(req, 'api_key.delete', { targetType: 'api_key', targetId: req.params.id });
  res.json({ ok: true });
}));
r.post('/keys/test', ah(async (req, res) => {
  const k = await groq.getGroqKey(req.user.id);
  const t0 = Date.now();
  try {
    const list = await groq.listModels(k.key);
    res.json({ ok: true, source: k.source, models: list.length, latencyMs: Date.now() - t0 });
  } catch (e) {
    if (k.keyId) await db.query('UPDATE api_keys SET last_error=$2 WHERE id=$1', [k.keyId, e.message.slice(0, 500)]);
    res.json({ ok: false, source: k.source, error: e.message });
  }
}));

// ---- providers & models ----
r.get('/providers', ah(async (_req, res) => res.json(await db.many('SELECT id, slug, name, base_url, is_enabled, config FROM ai_providers ORDER BY name'))));
r.get('/models', ah(async (req, res) => {
  let key = null; try { key = (await groq.getGroqKey(req.user.id)).key; } catch {}
  res.json({ ...(await getModels(req.user.id, { key })), hasKey: !!key });
}));
r.post('/models', ah(async (req, res) => {
  const b = validate(req.body, {
    modelId: { type: 'string', required: true, max: 200, pattern: /^[\w./:-]+$/ }, name: { type: 'string', max: 120 },
    category: { type: 'string', enum: ['general', 'coding', 'reasoning', 'fast', 'long_context'], default: 'general' },
    contextWindow: { type: 'number', min: 512, max: 10000000, default: 131072 }, maxOutputTokens: { type: 'number', min: 16, max: 1000000, default: 8192 },
    supportsTools: { type: 'boolean', default: false }, supportsParallelTools: { type: 'boolean', default: false }, supportsVision: { type: 'boolean', default: false },
    supportsBrowserSearch: { type: 'boolean', default: false }, priority: { type: 'number', min: 0, max: 1000, default: 50 },
  });
  // Validate against Groq's live model list — no invented models
  const k = await groq.getGroqKey(req.user.id);
  const live = await groq.listModels(k.key);
  if (!live.some((m) => m.id === b.modelId)) throw new HttpError(400, `Model ${b.modelId} tidak tersedia di akun Groq ini`);
  const prov = await db.one(`SELECT id FROM ai_providers WHERE slug='groq'`);
  const row = await db.one(`INSERT INTO ai_models (provider_id, user_id, model_id, display_name, category, context_window, max_output_tokens, supports_tools, supports_parallel_tools, supports_vision, supports_browser_search, priority)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
  [prov.id, req.user.id, b.modelId, b.name || b.modelId, b.category, b.contextWindow, b.maxOutputTokens, b.supportsTools, b.supportsParallelTools, b.supportsVision, b.supportsBrowserSearch, b.priority]);
  await audit(req, 'model.add', { targetType: 'ai_model', targetId: row.id, details: { modelId: b.modelId } });
  res.status(201).json(row);
}));
r.patch('/models/:id', ah(async (req, res) => {
  assertUuid(req.params.id);
  const b = validate(req.body, { enabled: { type: 'boolean' }, category: { type: 'string', enum: ['general', 'coding', 'reasoning', 'fast', 'long_context'] }, priority: { type: 'number', min: 0, max: 1000 } });
  const isAdmin = req.user.role === 'admin';
  const row = await db.one(`UPDATE ai_models SET is_enabled=COALESCE($2,is_enabled), category=COALESCE($3::model_category,category), priority=COALESCE($4,priority)
    WHERE id=$1 AND (user_id=$5 OR ($6 AND user_id IS NULL)) RETURNING id`, [req.params.id, b.enabled ?? null, b.category || null, b.priority ?? null, req.user.id, isAdmin]);
  if (!row) throw new HttpError(403, 'Hanya model milik sendiri (atau admin untuk model global) yang dapat diubah');
  res.json({ ok: true });
}));
r.delete('/models/:id', ah(async (req, res) => {
  assertUuid(req.params.id);
  const isAdmin = req.user.role === 'admin';
  const row = await db.one('DELETE FROM ai_models WHERE id=$1 AND (user_id=$2 OR ($3 AND user_id IS NULL)) RETURNING id', [req.params.id, req.user.id, isAdmin]);
  if (!row) throw new HttpError(403, 'Model tidak dapat dihapus');
  await audit(req, 'model.delete', { targetType: 'ai_model', targetId: req.params.id });
  res.json({ ok: true });
}));
r.post('/router/preview', ah(async (req, res) => {
  const b = validate(req.body, { prompt: { type: 'string', required: true, max: 20000 }, mode: { type: 'string', default: 'chat' } });
  let key = null; try { key = (await groq.getGroqKey(req.user.id)).key; } catch {}
  const { models } = await getModels(req.user.id, { key });
  res.json(route({ prompt: b.prompt, mode: b.mode, models, needTools: ['agent', 'computer'].includes(b.mode), needBrowserSearch: b.mode === 'research' }) || { model: null, reason: 'Tidak ada model tersedia' });
}));

// ---- usage, request logs, errors ----
r.get('/usage', ah(async (req, res) => {
  const days = Math.min(90, Math.max(1, parseInt(req.query.days || '30', 10)));
  const daily = await db.many(`SELECT day, requests, prompt_tokens, completion_tokens, tool_calls, errors FROM usage_analytics WHERE user_id=$1 AND day >= current_date - $2::int ORDER BY day`, [req.user.id, days]);
  const byModel = await db.many(`SELECT model, count(*)::int AS requests, sum(prompt_tokens+completion_tokens)::bigint AS tokens, round(avg(latency_ms))::int AS avg_latency
    FROM usage_records WHERE user_id=$1 AND created_at > now() - ($2 || ' days')::interval GROUP BY model ORDER BY requests DESC`, [req.user.id, String(days)]);
  const totals = await db.one(`SELECT count(*)::int AS requests, COALESCE(sum(prompt_tokens),0)::bigint AS prompt_tokens, COALESCE(sum(completion_tokens),0)::bigint AS completion_tokens,
    count(*) FILTER (WHERE NOT success)::int AS errors FROM usage_records WHERE user_id=$1 AND created_at > now() - ($2 || ' days')::interval`, [req.user.id, String(days)]);
  const counts = await db.one(`SELECT (SELECT count(*) FROM projects WHERE user_id=$1 AND deleted_at IS NULL)::int AS projects,
    (SELECT count(*) FROM conversations WHERE user_id=$1 AND deleted_at IS NULL)::int AS conversations,
    (SELECT count(*) FROM agent_tasks WHERE user_id=$1)::int AS agent_tasks`, [req.user.id]);
  res.json({ days, daily, byModel, totals, counts });
}));
r.get('/request-logs', ah(async (req, res) => {
  const onlyErrors = req.query.errors === '1';
  res.json(await db.many(`SELECT id, provider, model, endpoint, prompt_tokens, completion_tokens, tool_calls, latency_ms, status_code, success, error, created_at
    FROM usage_records WHERE user_id=$1 AND ($2::boolean = false OR success = false) ORDER BY created_at DESC LIMIT 200`, [req.user.id, onlyErrors]));
}));
r.get('/rate-limits', (_req, res) => res.json({ chat: { windowMs: 60000, max: 30 }, agent: { windowMs: 60000, max: 10 }, auth: { windowMs: 900000, max: 20 }, api: { windowMs: 60000, max: 300 } }));

// ---- AI Playground: raw, non-persisted completion with full parameter control ----
r.post('/playground', rateLimit({ windowMs: 60000, max: 30, name: 'playground' }), ah(async (req, res) => {
  const b = validate(req.body, { model: { type: 'string', required: true, max: 200 }, system: { type: 'string', max: 20000, default: '' }, prompt: { type: 'string', required: true, min: 1, max: 100000 },
    temperature: { type: 'number', min: 0, max: 2, default: 0.7 }, maxTokens: { type: 'number', min: 16, max: 32768, default: 1024 }, topP: { type: 'number', min: 0, max: 1, default: 1 } });
  const k = await groq.getGroqKey(req.user.id);
  const { models } = await getModels(req.user.id, { key: k.key });
  let model = b.model;
  let reason = 'Dipilih manual';
  if (model === 'auto') { const rt = route({ prompt: b.prompt, mode: 'chat', models }); if (!rt) throw new HttpError(400, 'Tidak ada model tersedia'); model = rt.model; reason = rt.reason; }
  else if (!models.some((m) => m.modelId === model && m.enabled && m.available !== false)) throw new HttpError(400, 'Model tidak tersedia / tidak aktif');
  const sse = openSse(res); const ac = new AbortController(); res.on('close', () => ac.abort());
  sse.send('meta', { model, reason });
  const t0 = Date.now(); let usage = null; let error = null;
  try {
    const messages = [...(b.system ? [{ role: 'system', content: b.system }] : []), { role: 'user', content: b.prompt }];
    const out = await groq.stream(k.key, { model, messages, temperature: b.temperature, max_completion_tokens: b.maxTokens, top_p: b.topP }, { signal: ac.signal, onDelta: (d) => sse.send('delta', { text: d }), onReasoning: (d) => sse.send('reasoning', { text: d }) });
    usage = out.usage;
  } catch (e) { error = e.message; sse.send('error', { message: e.message }); }
  const latencyMs = Date.now() - t0;
  await groq.recordUsage(req.user.id, { model, endpoint: 'playground', usage, latencyMs, success: !error, error });
  sse.send('done', { usage, latencyMs }); sse.end();
}));

module.exports = r;
