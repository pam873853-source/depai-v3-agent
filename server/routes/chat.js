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
const TEXT_EXT = new Set(['.txt', '.js', '.ts', '.jsx', '.tsx', '.html', '.css', '.json', '.py', '.php', '.sql', '.md', '.csv', '.xml', '.yaml', '.yml', '.log', '.svg']);
const IMAGE_MIME_BY_EXT = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.bmp', 'image/bmp'],
  ['.avif', 'image/avif'],
  ['.ico', 'image/x-icon'],
  ['.tif', 'image/tiff'],
  ['.tiff', 'image/tiff'],
  ['.heic', 'image/heic'],
  ['.heif', 'image/heif'],
]);
const EXT_BY_MIME = new Map([
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/webp', '.webp'],
  ['image/gif', '.gif'],
  ['image/bmp', '.bmp'],
  ['image/avif', '.avif'],
  ['image/x-icon', '.ico'],
  ['image/tiff', '.tiff'],
  ['image/heic', '.heic'],
  ['image/heif', '.heif'],
]);
const GROQ_VISION_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
const STRICT_RASTER_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);

function sniffImageMime(buf) {
  if (!buf || buf.length < 4) return null;
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 6 && buf.slice(0, 6).toString('ascii').startsWith('GIF8')) return 'image/gif';
  if (buf.length >= 12 && buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buf[0] === 0x42 && buf[1] === 0x4d) return 'image/bmp';
  return null;
}

function resolveImageUpload(buf, ext, mimetype) {
  const sniffed = sniffImageMime(buf);
  if (sniffed) return { mime: sniffed, ext: ext && IMAGE_MIME_BY_EXT.has(ext) ? ext : (EXT_BY_MIME.get(sniffed) || '.png') };
  if (STRICT_RASTER_EXT.has(ext)) return { invalid: true };
  if (IMAGE_MIME_BY_EXT.has(ext)) return { mime: IMAGE_MIME_BY_EXT.get(ext), ext };
  const rawMime = String(mimetype || '').toLowerCase().split(';')[0].trim();
  if (rawMime.startsWith('image/') && rawMime !== 'image/svg+xml') return { mime: rawMime, ext: EXT_BY_MIME.get(rawMime) || ext || '.png' };
  return null;
}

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
      COALESCE(json_agg(json_build_object(
        'id', a.id, 'filename', a.filename, 'size', a.size_bytes, 'extension', a.extension,
        'mimeType', a.mime_type, 'isImage', (a.data_url IS NOT NULL),
        'url', CASE WHEN a.data_url IS NOT NULL THEN '/api/attachments/' || a.id::text ELSE NULL END
      )) FILTER (WHERE a.id IS NOT NULL), '[]') AS attachments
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
    if (conv.title === 'New Chat') {
      const titleBase = b.content?.trim() ? b.content : (b.attachmentIds.length ? 'Screenshot / Lampiran' : 'File upload');
      await db.query('UPDATE conversations SET title=$2 WHERE id=$1', [conv.id, titleBase.replace(/\s+/g, ' ').slice(0, 60)]);
    }
  }

  // --- build context ---
  const maxHist = settings?.context_settings?.maxHistoryMessages || 30;
  const hist = (await db.many(`SELECT id, role, content FROM messages WHERE conversation_id=$1 AND deleted_at IS NULL AND role IN ('user','assistant') ORDER BY created_at DESC LIMIT $2`, [conv.id, maxHist])).reverse();
  const atts = await db.many(`SELECT a.id, a.message_id, a.filename, a.mime_type, a.text_content, a.data_url, a.zip_upload_id FROM message_attachments a JOIN messages m ON m.id=a.message_id
    WHERE m.conversation_id=$1 AND m.deleted_at IS NULL ORDER BY a.created_at`, [conv.id]);
  const maxChars = settings?.context_settings?.maxFileChars || 60000;
  let contextChars = 0;
  for (const m of hist) {
    for (const a of atts.filter((x) => x.message_id === m.id && !x.data_url)) {
      contextChars += Math.min((a.text_content || '').length, maxChars);
    }
  }
  const currentImgAtts = atts.filter((a) => a.message_id === userMsg.id && a.data_url && GROQ_VISION_MIMES.has(a.mime_type));
  const allVisionImgs = atts.filter((a) => a.data_url && GROQ_VISION_MIMES.has(a.mime_type));
  const hasCurrentImages = currentImgAtts.length > 0;

  const { models } = await getModels(req.user.id, { key: keyInfo.key });
  const research = b.mode ? b.mode === 'research' : conv.mode === 'research';
  let model = b.model; let reason = 'Dipilih manual';
  if ((!model || model === 'auto') && settings?.auto_model_router === false && settings?.default_model) {
    const def = models.find((m) => m.modelId === settings.default_model && m.enabled && m.available !== false);
    if (def && (!hasCurrentImages || def.supportsVision)) {
      model = settings.default_model; reason = 'Default model (Auto Router dimatikan di Settings)';
    }
  }
  if (!model || model === 'auto') {
    const rt = route({ prompt: userMsg.content, mode: research ? 'research' : conv.mode, contextChars, models, needBrowserSearch: research && !hasCurrentImages, needVision: hasCurrentImages });
    if (!rt) throw new HttpError(400, hasCurrentImages ? 'Tidak ada model vision yang tersedia. Aktifkan Llama 4 Scout Vision di Model Explorer.' : 'Tidak ada model yang tersedia. Periksa API key dan Model Explorer.');
    model = rt.model; reason = rt.reason;
  } else if (hasCurrentImages) {
    const chosen = models.find((m) => m.modelId === model);
    if (chosen && !chosen.supportsVision) {
      const rt = route({ prompt: userMsg.content, mode: 'chat', contextChars, models, needVision: true });
      if (!rt) throw new HttpError(400, `Model ${model} tidak mendukung gambar/screenshot dan tidak ada model vision tersedia.`);
      model = rt.model; reason = `Dialihkan ke model vision (${rt.model}) untuk membaca gambar`;
    }
  }
  const meta = models.find((m) => m.modelId === model);
  // Groq vision models accept up to 5 images per request (keep the newest 5).
  const includedImageIds = meta?.supportsVision ? new Set(allVisionImgs.slice(-5).map((a) => a.id)) : new Set();
  const msgs = hist.map((m) => {
    let textContent = m.content;
    const imgParts = [];
    for (const a of atts.filter((x) => x.message_id === m.id)) {
      if (a.data_url) {
        if (includedImageIds.has(a.id)) imgParts.push({ type: 'image_url', image_url: { url: a.data_url } });
        else textContent += `\n\n[Gambar terlampir: ${a.filename}]`;
      } else {
        const t = (a.text_content || '').slice(0, maxChars);
        textContent += `\n\n--- Attachment: ${a.filename} ---\n${t}`;
      }
    }
    if (imgParts.length) {
      return { role: m.role, content: [{ type: 'text', text: textContent.trim() ? textContent : 'Tolong analisis gambar/screenshot ini.' }, ...imgParts] };
    }
    return { role: m.role, content: textContent };
  });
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

/** Upload attachments (images/screenshots, text/code files, and ZIP projects). */
r.post('/uploads', upload.array('files', 10), ah(async (req, res) => {
  if (!req.files?.length) throw new HttpError(400, 'Tidak ada file');
  const out = [];
  for (const f of req.files) {
    const rawName = path.basename(f.originalname || 'file').replace(/[^\w.\- ()]/g, '_').slice(0, 200) || 'file';
    const ext = path.extname(rawName).toLowerCase();
    if (ext === '.zip') {
      if (f.buffer.slice(0, 2).toString('hex') !== '504b') throw new HttpError(400, `${rawName} bukan file ZIP valid`);
      const result = await importZipAsProject(req, f.buffer, rawName, req.body.projectId);
      const att = await db.one(`INSERT INTO message_attachments (user_id, filename, mime_type, size_bytes, extension, text_content, zip_upload_id) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [req.user.id, rawName, 'application/zip', f.size, 'zip', result.contextText, result.zipUploadId]);
      out.push({ id: att.id, filename: rawName, size: f.size, extension: 'zip', project: result.project, extraction: result.extraction });
    } else if (TEXT_EXT.has(ext)) {
      const text = f.buffer.toString('utf8');
      if (text.includes('\u0000')) throw new HttpError(400, `${rawName} terdeteksi sebagai file biner`);
      const att = await db.one(`INSERT INTO message_attachments (user_id, filename, mime_type, size_bytes, extension, text_content) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [req.user.id, rawName, f.mimetype, f.size, ext.slice(1), text.slice(0, 500000)]);
      out.push({ id: att.id, filename: rawName, size: f.size, extension: ext.slice(1) });
    } else {
      const img = resolveImageUpload(f.buffer, ext, f.mimetype);
      if (img?.invalid) throw new HttpError(400, `${rawName} bukan file gambar yang valid`);
      if (img) {
        const finalExt = img.ext || '.png';
        const finalName = ext ? rawName : `${rawName}${finalExt}`;
        const dataUrl = `data:${img.mime};base64,${f.buffer.toString('base64')}`;
        const att = await db.one(
          `INSERT INTO message_attachments (user_id, filename, mime_type, size_bytes, extension, data_url) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
          [req.user.id, finalName, img.mime, f.size, finalExt.slice(1), dataUrl]
        );
        out.push({ id: att.id, filename: finalName, size: f.size, extension: finalExt.slice(1), mimeType: img.mime, isImage: true, url: `/api/attachments/${att.id}` });
      } else {
        throw new HttpError(415, `Format ${ext || '(tanpa ekstensi)'} tidak didukung. Didukung: Gambar (PNG, JPG, WEBP, GIF, BMP, AVIF, HEIC, SVG), ZIP, ${[...TEXT_EXT].join(', ')}`);
      }
    }
  }
  res.status(201).json(out);
}));

/** Serve an uploaded image attachment (authenticated owner only). */
r.get('/attachments/:id', ah(async (req, res) => {
  assertUuid(req.params.id);
  const att = await db.one('SELECT mime_type, data_url FROM message_attachments WHERE id=$1 AND user_id=$2', [req.params.id, req.user.id]);
  if (!att || !att.data_url) throw new HttpError(404, 'Lampiran gambar tidak ditemukan');
  const m = /^data:([^;]+);base64,(.+)$/.exec(att.data_url);
  if (!m) throw new HttpError(404, 'Format gambar tidak valid');
  res.set({ 'Content-Type': att.mime_type || m[1], 'Cache-Control': 'private, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
  res.send(Buffer.from(m[2], 'base64'));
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
