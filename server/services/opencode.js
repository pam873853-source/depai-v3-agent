'use strict';
/**
 * OpenCode integration via the official `opencode serve` HTTP API (OpenAPI at GET /doc).
 * Endpoints used: GET /global/health, GET /config/providers, PUT /auth/{providerID}, POST /session,
 * POST /session/{id}/prompt_async, GET /event (SSE), GET /session/{id}/message, POST /session/{id}/abort,
 * GET /session/{id}/diff, POST /permission/{requestID}/reply.
 * DEPAI forwards the user's Groq key into OpenCode (PUT /auth/groq) so OpenCode can use Groq models.
 */
const path = require('path');
const { config } = require('../config');
const { HttpError } = require('../lib/http');

function base() { if (!config.opencode.url) throw new HttpError(503, 'OPENCODE_URL belum dikonfigurasi'); return config.opencode.url.replace(/\/$/, ''); }
function headers(extra = {}) {
  const h = { 'content-type': 'application/json', ...extra };
  if (config.opencode.password) h.authorization = 'Basic ' + Buffer.from(`${config.opencode.username}:${config.opencode.password}`).toString('base64');
  return h;
}
/** Directory of a project workspace as seen by the OpenCode server. */
function dirFor(workspaceId) { return path.join(config.opencode.workspaces || config.executor.workspaces, workspaceId); }

async function oc(method, p, { json, query, signal, raw } = {}) {
  const url = new URL(base() + p);
  for (const [k, v] of Object.entries(query || {})) if (v !== undefined) url.searchParams.set(k, v);
  let res;
  try { res = await fetch(url, { method, headers: headers(), body: json !== undefined ? JSON.stringify(json) : undefined, signal }); }
  catch (e) { if (e.name === 'AbortError') throw e; throw new HttpError(503, `OpenCode tidak dapat dihubungi: ${e.message}`); }
  if (raw) return res;
  const text = await res.text();
  let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) throw new HttpError(res.status >= 500 ? 502 : res.status, `OpenCode ${res.status}: ${typeof data === 'string' ? data.slice(0, 300) : JSON.stringify(data).slice(0, 300)}`);
  return data;
}

async function health() {
  try { const h = await oc('GET', '/global/health', { signal: AbortSignal.timeout(4000) }); return { available: !!h?.healthy, version: h?.version, url: config.opencode.url }; }
  catch (e) { return { available: false, error: e.message, url: config.opencode.url || null }; }
}
async function providers(directory) {
  const r = await oc('GET', '/config/providers', { query: { directory } });
  return {
    default: r.default || {},
    providers: (r.providers || []).map((p) => ({ id: p.id, name: p.name || p.id, models: Object.values(p.models || {}).map((m) => ({ id: m.id, name: m.name || m.id, toolCall: m.tool_call ?? m.capabilities?.toolcall, contextWindow: m.limit?.context })) })),
  };
}
/** Store an API key for a provider inside OpenCode's auth store (official PUT /auth/{providerID}). */
async function setProviderKey(providerID, key) { return oc('PUT', `/auth/${encodeURIComponent(providerID)}`, { json: { type: 'api', key } }); }

/** Map DEPAI tool permissions onto an OpenCode permission ruleset. */
function rulesetFrom(perms) {
  const act = (p) => (!p || !p.enabled || p.level === 'disabled' ? 'deny' : p.level === 'ask' ? 'ask' : 'allow');
  return [
    { permission: 'edit', pattern: '*', action: act(perms.file_write) },
    { permission: 'bash', pattern: '*', action: act(perms.terminal) },
    { permission: 'webfetch', pattern: '*', action: act(perms.network) },
    { permission: 'external_directory', pattern: '*', action: 'deny' },
  ];
}
async function createSession(directory, { title, perms }) {
  return oc('POST', '/session', { query: { directory }, json: { title: title?.slice(0, 100) || 'DEPAI task', ...(perms ? { permission: rulesetFrom(perms) } : {}) } });
}
async function promptAsync(directory, sessionID, { providerID, modelID, text, system }) {
  return oc('POST', `/session/${sessionID}/prompt_async`, { query: { directory }, json: { model: { providerID, modelID }, parts: [{ type: 'text', text }], ...(system ? { system } : {}) } });
}
const messages = (directory, sessionID) => oc('GET', `/session/${sessionID}/message`, { query: { directory } });
const diff = (directory, sessionID) => oc('GET', `/session/${sessionID}/diff`, { query: { directory } });
const abort = (directory, sessionID) => oc('POST', `/session/${sessionID}/abort`, { query: { directory } });
const status = (directory) => oc('GET', '/session/status', { query: { directory } });
const replyPermission = (directory, requestID, reply) => oc('POST', `/permission/${encodeURIComponent(requestID)}/reply`, { query: { directory }, json: { reply } });

/**
 * Subscribe to the OpenCode SSE event stream and forward events of one session until it becomes idle.
 * Resolves with the final assistant text.
 */
async function streamSession(directory, sessionID, { onEvent, signal, timeoutMs = 20 * 60 * 1000 }) {
  const ac = new AbortController();
  const stop = () => ac.abort();
  signal?.addEventListener?.('abort', stop, { once: true });
  const timer = setTimeout(stop, timeoutMs);
  const res = await oc('GET', '/event', { query: { directory }, raw: true, signal: ac.signal });
  if (!res.ok) throw new HttpError(502, 'Gagal membuka event stream OpenCode');
  const reader = res.body.getReader(); const dec = new TextDecoder();
  let buf = ''; let sawBusy = false; const texts = new Map();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
        const line = chunk.split('\n').find((l) => l.startsWith('data:'));
        if (!line) continue;
        let ev; try { ev = JSON.parse(line.slice(5)); } catch { continue; }
        const props = ev.properties || {};
        const sid = props.sessionID || props.part?.sessionID || props.info?.sessionID;
        if (sid !== sessionID) continue;
        if (ev.type === 'message.part.updated' && props.part?.type === 'text') texts.set(props.part.id, { msg: props.part.messageID, text: props.part.text });
        onEvent?.(ev);
        if (ev.type === 'session.status') {
          if (props.status?.type === 'busy') sawBusy = true;
          if (props.status?.type === 'idle' && sawBusy) return [...texts.values()].map((t) => t.text).join('\n');
        }
        if (ev.type === 'session.idle' && sawBusy) return [...texts.values()].map((t) => t.text).join('\n');
        if (ev.type === 'session.error') throw new HttpError(502, 'OpenCode error: ' + JSON.stringify(props.error || props).slice(0, 400));
      }
    }
    return [...texts.values()].map((t) => t.text).join('\n');
  } finally {
    clearTimeout(timer); signal?.removeEventListener?.('abort', stop); try { ac.abort(); } catch {}
  }
}

module.exports = { health, providers, setProviderKey, createSession, promptAsync, messages, diff, abort, status, replyPermission, streamSession, dirFor, rulesetFrom };
