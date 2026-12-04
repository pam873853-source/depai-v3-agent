'use strict';
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const multer = require('multer');
const db = require('../db/pool');
const { ah, validate, HttpError, assertUuid } = require('../lib/http');
const { openSse } = require('../lib/sse');
const { audit } = require('../lib/audit');
const groq = require('../services/groq');
const { getModels, route } = require('../services/models');
const projects = require('../services/projects');
const { executor } = require('../services/executorClient');
const { config } = require('../config');
const { rateLimit } = require('../middleware/rateLimit');

const r = express.Router();
const TEXT_EXT = new Set(['.txt', '.js', '.ts', '.jsx', '.tsx', '.html', '.css', '.json', '.py', '.php', '.sql', '.md']);
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: config.limits.maxUploadMb * 1024 * 1024, files: 10 } });
const chatLimiter = rateLimit({ windowMs: 60000, max: 30, name: 'chat' });

async function getConv(userId, id) {
  assertUuid(id);
  const c = await db.one('SELECT * FROM conversations WHERE id=$1 AND user_id=$2 AND deleted_at IS NULL', [id, userId]);
  if (!c) throw new HttpError(404, 'Percakapan tidak ditemukan');
  return c;
}

r.get('/conversations', ah(async (req, res) => {
  const q = req.query.q ? `%${String(req.query.q).slice(0, 100)}%` : null;
  res.json(await db.many(`SELECT id, title, mode, current_model, pinned, project_id, updated_at FROM conversations
    WHERE user_id=$1 AND deleted_at IS NULL AND ($2::text IS NULL OR title ILIKE $2) ORDER BY pinned DESC, updated_at DESC LIMIT 200`, [req.user.id, q]));
}));
r.post('/conversations', ah(async (req, res) => {
  const b = validate(req.body, { title: { type: 'string', max: 200 }, mode: { type: 'string', enum: ['chat', 'agent', 'computer', 'research', 'playground'], default: 'chat' }, projectId: { type: 'string' } });
  if (b.projectId) await projects.getProject(req.user.id, assertUuid(b.projectId));
  res.status(201).json(await db.one('INSERT INTO conversations (user_id, title, mode, project_id) VALUES ($1,$2,$3,$4) RETURNING *', [req.user.id, b.title || 'New Chat', b.mode, b.projectId || null]));
}));
r.get('/conversations/:id', ah(async (req, res) => {
  const c = await getConv(req.user.id, req.params.id);
  const messages = await db.many(`SELECT m.id, m.role, m.content, m.model, m.router_reason, m.metadata, m.created_at, m.prompt_tokens, m.completion_tokens, m.latency_ms,
      COALESCE(json_agg(json_build_object('id',a.id,'filename',a.filename,'size',a.size_bytes,'extension',a.extension)) FILTER (WHERE a.id IS NOT NULL), '[]') AS attachments
    FROM messages m LEFT JOIN message_attachments a ON a.message_id=m.id
    WHERE m.conversation_id=$1 AND m.deleted_at IS NULL AND m.role IN ('user','assistant') GROUP BY m.id ORDER BY m.created_at`, [c.id]);
  res.json({ ...c, messages });
}));
r.patch('/conversations/:id', ah(async (req, res) => {
  const c = await getConv(req.user.id, req.params.id);
  const b = validate(req.body, { title: { type: 'string', min: 1, max: 200 }, pinned: { type: 'boolean' }, projectId: { type: 'string' } });
  if (b.projectId) await projects.getProject(req.user.id, assertUuid(b.projectId));
  res.json(await db.one('UPDATE conversations SET title=COALESCE($2,title), pinned=COALESCE($3,pinned), project_id=COALESCE($4,project_id) WHERE id=$1 RETURNING *', [c.id, b.title ?? null, b.pinned ?? null, b.projectId || null]));
}));
r.delete('/conversations/:id', ah(async (req, res) => {
  const c = await getConv(req.user.id, req.params.id);
  await db.query('UPDATE conversations SET deleted_at=now() WHERE id=$1', [c.id]);
  res.json({ ok: true });
}));

/** Stream an AI reply. Supports regenerate, edit prompt, manual/auto model, stop (client abort). */
r.post('/conversations/:id/stream', chatLimiter, ah(async (req, res) => {
  const conv = await getConv(req.user.id, req.params.id);
  const b = validate(req.body, {
    content: { type: 'string', max: 100000, trim: false }, model: { type: 'string', max: 200, default: 'auto' },
    attachmentIds: { type: 'array', max: 10, default: [] }, regenerate: { type: 'boolean', default: false }, editMessageId: { type: 'string' },
    mode: { type: 'string', enum: ['chat', 'research'] }, // per-message mode picked in the composer
  });
  const keyInfo = await groq.getGroqKey(req.user.id);
  const settings = await db.one('SELECT * FROM user_settings WHERE user_id=$1', [req.user.id]);

  // --- resolve the user message (new / edited / regenerate) ---
  let userMsg;
  if (b.regenerate) {
    userMsg = await db.one(`SELECT * FROM messages WHERE conversation_id=$1 AND role='user' AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1`, [conv.id]);
    if (!userMsg) throw new HttpError(400, 'Tidak ada pesan untuk di-regenerate');
    await db.query(`UPDATE messages SET deleted_at=now() WHERE conversation_id=$1 AND created_at > $2 AND deleted_at IS NULL`, [conv.id, userMsg.created_at]);
  } else if (b.editMessageId) {
    assertUuid(b.editMessageId);
    if (!b.content?.trim()) throw new HttpError(422, 'Konten wajib diisi');
    userMsg = await db.one(`UPDATE messages SET content=$3, metadata = metadata || '{"edited":true}' WHERE id=$1 AND conversation_id=$2 AND role='user' RETURNING *`, [b.editMessageId, conv.id, b.content]);
    if (!userMsg) throw new HttpError(404, 'Pesan tidak ditemukan');
    await db.query(`UPDATE messages SET deleted_at=now() WHERE conversation_id=$1 AND created_at > $2 AND deleted_at IS NULL`, [conv.id, userMsg.created_at]);
  } else {
    if (!b.content?.trim() && !b.attachmentIds.length) throw new HttpError(422, 'Pesan kosong');
    userMsg = await db.one(`INSERT INTO messages (conversation_id, role, content) VALUES ($1,'user',$2) RETURNING *`, [conv.id, b.content || '']);
    if (b.attachmentIds.length) {
      const ids = b.attachmentIds.filter((x) => /^[0-9a-f-]{36}$/i.test(x));
      await db.query('UPDATE message_attachments SET message_id=$1 WHERE id = ANY($2::uuid[]) AND user_id=$3 AND message_id IS NULL', [userMsg.id, ids, req.user.id]);
    }
    if (conv.title === 'New Chat') await db.query('UPDATE conversations SET title=$2 WHERE id=$1', [conv.id, (b.content || 'File upload').replace(/\s+/g, ' ').slice(0, 60)]);
  }

  // --- build context ---
  const maxHist = settings?.context_settings?.maxHistoryMessages || 30;
  const hist = (await db.many(`SELECT id, role, content FROM messages WHERE conversation_id=$1 AND deleted_at IS NULL AND role IN ('user','assistant') ORDER BY created_at DESC LIMIT $2`, [conv.id, maxHist])).reverse();
  const atts = await db.many(`SELECT a.message_id, a.filename, a.text_content, a.zip_upload_id FROM message_attachments a JOIN messages m ON m.id=a.message_id
    WHERE m.conversation_id=$1 AND m.deleted_at IS NULL`, [conv.id]);
  const maxChars = settings?.context_settings?.maxFileChars || 60000;
  let contextChars = 0;
  const msgs = hist.map((m) => {
    let content = m.content;
    for (const a of atts.filter((x) => x.message_id === m.id)) {
      const t = (a.text_content || '').slice(0, maxChars); contextChars += t.length;
      content += `\n\n--- Attachment: ${a.filename} ---\n${t}`;
    }
    return { role: m.role, content };
  });
  const { models } = await getModels(req.user.id, { key: keyInfo.key });
  const research = b.mode ? b.mode === 'research' : conv.mode === 'research';
  let model = b.model; let reason = 'Dipilih manual';
  if ((!model || model === 'auto') && settings?.auto_model_router === false && settings?.default_model && models.some((m) => m.modelId === settings.default_model && m.enabled && m.available !== false)) {
    model = settings.default_model; reason = 'Default model (Auto Router dimatikan di Settings)';
  }
  if (!model || model === 'auto') {
    const rt = route({ prompt: userMsg.content, mode: research ? 'research' : conv.mode, contextChars, models, needBrowserSearch: research });
    if (!rt) throw new HttpError(400, 'Tidak ada model yang tersedia. Periksa API key dan Model Explorer.');
    model = rt.model; reason = rt.reason;
  }
  const meta = models.find((m) => m.modelId === model);
  const system = research
    ? 'You are DEPAI Research. Search the web, then answer accurately in the user\'s language with a Sources list of URLs.'
    : `You are DEPAI V3.0, an expert AI assistant and software engineer. Answer in the user's language${settings?.language === 'en' ? ' (default: English)' : ' (default: Bahasa Indonesia)'}. Use Markdown; put code in fenced code blocks with a language tag.`;

  // model switching inside the same conversation
  if (conv.current_model !== model) await db.query(`UPDATE conversations SET current_model=$2, model_history = model_history || $3::jsonb WHERE id=$1`, [conv.id, model, JSON.stringify([{ model, at: new Date().toISOString(), reason }])]);
  await db.query('UPDATE conversations SET updated_at=now() WHERE id=$1', [conv.id]);

  const sse = openSse(res);
  const ac = new AbortController();
  res.on('close', () => ac.abort());
  sse.send('meta', { model, reason, userMessageId: userMsg.id, category: meta?.category });
  const t0 = Date.now(); let content = ''; let usage = null; let stopped = false; let error = null;
  try {
    const body = { model, messages: [{ role: 'system', content: system }, ...msgs], temperature: 0.6, max_completion_tokens: Math.min(meta?.maxOutputTokens || 8192, 16384) };
    if (research && meta?.supportsBrowserSearch) body.tools = [{ type: 'browser_search' }];
    const out = await groq.stream(keyInfo.key, body, { signal: ac.signal, onDelta: (d) => sse.send('delta', { text: d }), onReasoning: (d) => sse.send('reasoning', { text: d }) });
    content = out.content; usage = out.usage;
  } catch (e) {
    if (e.name === 'AbortError' || ac.signal.aborted) stopped = true; else { error = e.message; }
  }
  const latency = Date.now() - t0;
  const saved = await db.one(`INSERT INTO messages (conversation_id, role, content, model, router_reason, prompt_tokens, completion_tokens, latency_ms, metadata)
    VALUES ($1,'assistant',$2,$3,$4,$5,$6,$7,$8) RETURNING id, created_at`,
  [conv.id, content || (error ? '' : ''), model, reason, usage?.prompt_tokens || null, usage?.completion_tokens || null, latency, { stopped, error }]);
  await groq.recordUsage(req.user.id, { model, endpoint: research ? 'research' : 'chat', usage, latencyMs: latency, success: !error, error });
  if (error) sse.send('error', { message: error, messageId: saved.id });
  sse.send('done', { messageId: saved.id, model, usage, latencyMs: latency, stopped });
  sse.end();
}));

/** Upload attachments (text/code files and ZIP projects). */
r.post('/uploads', upload.array('files', 10), ah(async (req, res) => {
  if (!req.files?.length) throw new HttpError(400, 'Tidak ada file');
  const out = [];
  for (const f of req.files) {
    const filename = path.basename(f.originalname).replace(/[^\w.\- ()]/g, '_').slice(0, 200);
    const ext = path.extname(filename).toLowerCase();
    if (ext === '.zip') {
      if (f.buffer.slice(0, 2).toString('hex') !== '504b') throw new HttpError(400, `${filename} bukan file ZIP valid`);
      const result = await importZipAsProject(req, f.buffer, filename, req.body.projectId);
      const att = await db.one(`INSERT INTO message_attachments (user_id, filename, mime_type, size_bytes, extension, text_content, zip_upload_id) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [req.user.id, filename, 'application/zip', f.size, 'zip', result.contextText, result.zipUploadId]);
      out.push({ id: att.id, filename, size: f.size, extension: 'zip', project: result.project, extraction: result.extraction });
    } else if (TEXT_EXT.has(ext)) {
      const text = f.buffer.toString('utf8');
      if (text.includes('\u0000')) throw new HttpError(400, `${filename} terdeteksi sebagai file biner`);
      const att = await db.one(`INSERT INTO message_attachments (user_id, filename, mime_type, size_bytes, extension, text_content) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [req.user.id, filename, f.mimetype, f.size, ext.slice(1), text.slice(0, 500000)]);
      out.push({ id: att.id, filename, size: f.size, extension: ext.slice(1) });
    } else {
      throw new HttpError(415, `Format ${ext || '(tanpa ekstensi)'} tidak didukung. Didukung: ZIP, ${[...TEXT_EXT].join(', ')}`);
    }
  }
  res.status(201).json(out);
}));

async function importZipAsProject(req, buffer, filename, projectId) {
  const sha = crypto.createHash('sha256').update(buffer).digest('hex');
  let project;
  if (projectId) project = await projects.getProject(req.user.id, assertUuid(projectId));
  else project = await projects.createProject(req.user.id, { name: filename.replace(/\.zip$/i, '').slice(0, 100) || 'ZIP Project', source: 'zip' });
  const zu = await db.one(`INSERT INTO zip_uploads (user_id, project_id, filename, size_bytes, sha256, status) VALUES ($1,$2,$3,$4,$5,'extracting') RETURNING id`, [req.user.id, project.id, filename, buffer.length, sha]);
  let ex;
  try {
    ex = await executor.importZip(project.workspace_id, buffer, { maxEntries: config.limits.maxZipEntries, maxUncompressed: config.limits.maxUncompressedMb * 1024 * 1024, clean: projectId ? 0 : 1 });
  } catch (e) {
    await db.query(`UPDATE zip_uploads SET status='rejected', reject_reason=$2 WHERE id=$1`, [zu.id, e.message]);
    await audit(req, 'zip.rejected', { targetType: 'zip_upload', targetId: zu.id, details: { reason: e.message } });
    throw e;
  }
  const tree = (await executor.tree(project.workspace_id)).entries.filter((e) => !e.path.startsWith('.home'));
  await db.query(`INSERT INTO zip_extractions (zip_upload_id, files_extracted, files_skipped, total_uncompressed, skipped, tree) VALUES ($1,$2,$3,$4,$5,$6)`,
    [zu.id, ex.extracted, ex.skipped.length, ex.totalBytes, JSON.stringify(ex.skipped), JSON.stringify(tree.map((e) => e.path))]);
  await db.query(`UPDATE zip_uploads SET status='extracted' WHERE id=$1`, [zu.id]);
  const fresh = await projects.getProject(req.user.id, project.id);
  await projects.saveVersion(fresh, { message: `Import ZIP ${filename}`, createdBy: 'import' });
  await audit(req, 'zip.extracted', { targetType: 'project', targetId: project.id, details: { files: ex.extracted, skipped: ex.skipped.length } });
  const contextText = `ZIP project "${filename}" diekstrak ke project ${project.name} (id ${project.id}).\nStruktur:\n` + tree.map((e) => (e.type === 'dir' ? e.path + '/' : e.path)).join('\n').slice(0, 20000);
  return { project: { id: project.id, name: project.name }, extraction: { extracted: ex.extracted, skipped: ex.skipped, totalBytes: ex.totalBytes }, zipUploadId: zu.id, contextText };
}

module.exports = r;
module.exports.importZipAsProject = importZipAsProject;
