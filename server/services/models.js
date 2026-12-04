'use strict';
const db = require('../db/pool');
const groq = require('./groq');

const liveCache = new Map(); // keyHash -> {at, ids}
async function liveModelIds(key) {
  const k = key.slice(-12);
  const c = liveCache.get(k);
  if (c && Date.now() - c.at < 10 * 60 * 1000) return c.ids;
  const list = await groq.listModels(key);
  const ids = new Set(list.filter((m) => m.active !== false).map((m) => m.id));
  liveCache.set(k, { at: Date.now(), ids, raw: list });
  return ids;
}

/** Configured models (global + user's own) merged with live availability. */
async function getModels(userId, { key } = {}) {
  const rows = await db.many(`SELECT m.*, p.slug AS provider FROM ai_models m JOIN ai_providers p ON p.id=m.provider_id
     WHERE (m.user_id IS NULL OR m.user_id=$1) ORDER BY m.category, m.priority, m.model_id`, [userId]);
  let live = null; let liveError = null;
  if (key) { try { live = await liveModelIds(key); } catch (e) { liveError = e.message; } }
  const models = rows.map((m) => ({
    id: m.id, modelId: m.model_id, name: m.display_name, provider: m.provider, category: m.category,
    alsoCategories: m.metadata?.alsoCategories || [], contextWindow: m.context_window, maxOutputTokens: m.max_output_tokens,
    supportsTools: m.supports_tools, supportsParallelTools: m.supports_parallel_tools, supportsStreaming: m.supports_streaming,
    supportsVision: m.supports_vision, supportsBrowserSearch: m.supports_browser_search, preview: m.is_preview,
    enabled: m.is_enabled, priority: m.priority, custom: !!m.user_id, available: live ? live.has(m.model_id) : null,
  }));
  // Live models not in config are surfaced as "unconfigured" so users can add them.
  const unconfigured = live ? [...live].filter((id) => !rows.some((r) => r.model_id === id)) : [];
  return { models, unconfigured, liveChecked: !!live, liveError };
}

const RULES = [
  { cat: 'coding', re: /\b(code|coding|kode|function|fungsi|bug|refactor|api|endpoint|html|css|javascript|typescript|python|react|node|express|sql|script|class|component|komponen|build|buat(kan)? (aplikasi|website|web|app|project|proyek))\b/i, reason: 'Permintaan coding terdeteksi' },
  { cat: 'reasoning', re: /\b(debug|error|exception|stack ?trace|kenapa|why|analy[sz]e|analisis|reason|logika|logic|prove|bukti|step by step|langkah demi langkah|optimi[sz]e|matematika|math)\b/i, reason: 'Debugging / penalaran terdeteksi' },
];
/**
 * Auto Model Router — picks a model per task type, honoring capability requirements
 * (tools for agent mode, context size for big files) and live availability.
 */
function route({ prompt = '', mode = 'chat', contextChars = 0, models, needTools = false, needBrowserSearch = false, needVision = false }) {
  const usable = models.filter((m) => m.enabled && m.available !== false && m.supportsStreaming !== false
    && (!needTools || m.supportsTools) && (!needBrowserSearch || m.supportsBrowserSearch) && (!needVision || m.supportsVision));
  const estTokens = Math.ceil((contextChars + prompt.length) / 3.5);
  let category = 'fast'; let reason = 'Pertanyaan umum singkat → model cepat';
  if (needVision) { category = 'general'; reason = 'Gambar / screenshot terdeteksi → model vision'; }
  else if (needBrowserSearch) { category = 'reasoning'; reason = 'Web research → model dengan browser search'; }
  else if (estTokens > 100000) { category = 'long_context'; reason = `Konteks besar (~${estTokens} token) → model long context`; }
  else if (mode === 'agent' || mode === 'computer') { category = 'coding'; reason = 'Mode agent → model coding dengan tool calling'; }
  else {
    for (const r of RULES) if (r.re.test(prompt)) { category = r.cat; reason = r.reason; break; }
    if (category === 'fast' && prompt.length > 600) { category = 'general'; reason = 'Prompt panjang → model general'; }
  }
  const fits = (m) => m.contextWindow >= estTokens + 2000;
  const inCat = (c) => usable.filter((m) => (m.category === c || m.alsoCategories.includes(c)) && fits(m)).sort((a, b) => a.priority - b.priority);
  const order = needVision
    ? ['general', 'coding', 'reasoning', 'fast', 'long_context']
    : { coding: ['coding', 'reasoning', 'general'], reasoning: ['reasoning', 'coding', 'general'], fast: ['fast', 'general'], general: ['general', 'fast'], long_context: ['long_context', 'general', 'coding'] }[category];
  for (const c of order) { const pick = inCat(c)[0]; if (pick) return { model: pick.modelId, category, reason: c === category ? reason : `${reason} (fallback ke kategori ${c})` }; }
  const any = usable.filter(fits).sort((a, b) => a.priority - b.priority)[0];
  if (any) return { model: any.modelId, category, reason: reason + ' (fallback ke model tersedia)' };
  return null;
}

module.exports = { getModels, route, liveModelIds, liveCache };
