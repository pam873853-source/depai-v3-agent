'use strict';
const db = require('../db/pool');
const { config } = require('../config');
const { decrypt } = require('../lib/crypto');
const { HttpError } = require('../lib/http');

/** Resolve the Groq key for a user: user's encrypted key first, then system env fallback. Never sent to the browser. */
async function getGroqKey(userId) {
  const row = await db.one(`SELECT id, encrypted_key FROM api_keys WHERE user_id=$1 AND provider='groq' AND is_active AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1`, [userId]);
  if (row) { db.query('UPDATE api_keys SET last_used_at=now() WHERE id=$1', [row.id]).catch(() => {}); return { key: decrypt(row.encrypted_key), source: 'user', keyId: row.id }; }
  if (config.groqKey) return { key: config.groqKey, source: 'system' };
  throw new HttpError(400, 'Groq API key belum diatur. Buka API Management → Groq API Configuration.');
}

async function groqFetch(key, path, body, signal) {
  const res = await fetch(config.groqBase + path, {
    method: body ? 'POST' : 'GET', signal,
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const t = await res.text();
    let msg = t; try { msg = JSON.parse(t).error?.message || t; } catch {}
    throw new HttpError(res.status === 401 ? 400 : res.status, `Groq API error (${res.status}): ${msg.slice(0, 500)}`);
  }
  return res;
}

/** Live model list from Groq's official endpoint. */
async function listModels(key) {
  const r = await groqFetch(key, '/models');
  const j = await r.json();
  return j.data || [];
}

/** Non-streaming completion (used for agent tool-calling steps). */
async function complete(key, body, signal) {
  const r = await groqFetch(key, '/chat/completions', { ...body, stream: false }, signal);
  return r.json();
}

/** Streaming completion. Calls onDelta(text) for content; returns {content, usage, finishReason, toolCalls}. */
async function stream(key, body, { onDelta, onReasoning, signal } = {}) {
  const r = await groqFetch(key, '/chat/completions', { ...body, stream: true, stream_options: { include_usage: true } }, signal);
  const reader = r.body.getReader(); const dec = new TextDecoder();
  let buf = ''; let content = ''; let usage = null; let finishReason = null; const toolCalls = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') continue;
      let j; try { j = JSON.parse(data); } catch { continue; }
      if (j.x_groq?.usage) usage = j.x_groq.usage;
      if (j.usage) usage = j.usage;
      const ch = j.choices?.[0]; if (!ch) continue;
      if (ch.finish_reason) finishReason = ch.finish_reason;
      const d = ch.delta || {};
      if (d.reasoning) onReasoning?.(d.reasoning);
      if (d.content) { content += d.content; onDelta?.(d.content); }
      for (const tc of d.tool_calls || []) {
        const t = (toolCalls[tc.index] ||= { id: '', type: 'function', function: { name: '', arguments: '' } });
        if (tc.id) t.id = tc.id; if (tc.function?.name) t.function.name += tc.function.name; if (tc.function?.arguments) t.function.arguments += tc.function.arguments;
      }
    }
  }
  return { content, usage, finishReason, toolCalls: toolCalls.filter(Boolean) };
}

async function recordUsage(userId, { model, endpoint, usage, latencyMs, success = true, error, statusCode, toolCalls = 0 }) {
  try {
    await db.query(`INSERT INTO usage_records (user_id, provider, model, endpoint, prompt_tokens, completion_tokens, tool_calls, latency_ms, status_code, success, error)
      VALUES ($1,'groq',$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [userId, model, endpoint, usage?.prompt_tokens || 0, usage?.completion_tokens || 0, toolCalls, latencyMs || null, statusCode || (success ? 200 : 500), success, error ? String(error).slice(0, 1000) : null]);
  } catch (e) { console.error('[usage]', e.message); }
}

module.exports = { getGroqKey, listModels, complete, stream, recordUsage, groqFetch };
