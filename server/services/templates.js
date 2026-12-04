'use strict';
/** Real, runnable starter templates for Project Builder. */
const gitignore = 'node_modules/\n.env\n.env.*\n!.env.example\ndist/\n.next/\n__pycache__/\n.venv/\n';
const readme = (name, run, desc) => `# ${name}\n\n${desc}\n\n## Menjalankan\n\n\`\`\`bash\n${run}\n\`\`\`\n\nDibuat dengan DEPAI V3.0 Project Builder.\n`;
const slug = (n) => String(n).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'app';

const T = {
  'html-website': {
    name: 'HTML Website', icon: 'globe', description: 'Website statis HTML/CSS/JS',
    files: (n) => ({
      'index.html': `<!doctype html>\n<html lang="id">\n<head>\n  <meta charset="utf-8" />\n  <meta name="viewport" content="width=device-width, initial-scale=1" />\n  <title>${n}</title>\n  <link rel="stylesheet" href="style.css" />\n</head>\n<body>\n  <main class="hero">\n    <h1>${n}</h1>\n    <p>Website statis siap dikembangkan.</p>\n    <button id="btn">Klik saya</button>\n    <p id="out"></p>\n  </main>\n  <script src="script.js"></script>\n</body>\n</html>\n`,
      'style.css': `*{box-sizing:border-box}body{margin:0;font-family:Inter,system-ui,sans-serif;background:#080808;color:#f5f5f5}\n.hero{min-height:100vh;display:grid;place-content:center;text-align:center;gap:12px;padding:24px}\nbutton{background:#fff;color:#000;border:0;border-radius:10px;padding:12px 20px;font-weight:600;cursor:pointer}\n`,
      'script.js': `let n = 0;\ndocument.getElementById('btn').addEventListener('click', () => {\n  n++;\n  document.getElementById('out').textContent = 'Diklik ' + n + ' kali';\n});\n`,
      'README.md': readme(n, 'npx serve .', 'Website statis.'), '.gitignore': gitignore,
    }),
  },
  'node-website': {
    name: 'Node.js Website', icon: 'server', description: 'Website dengan server Node.js (tanpa dependency)',
    files: (n) => ({
      'package.json': JSON.stringify({ name: slug(n), version: '1.0.0', private: true, scripts: { start: 'node server.js', dev: 'node server.js', test: 'node --test' } }, null, 2) + '\n',
      'server.js': `const http = require('http');\nconst fs = require('fs');\nconst path = require('path');\nconst PORT = process.env.PORT || 3000;\nconst types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript' };\nfunction handler(req, res) {\n  if (req.url === '/api/health') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true })); }\n  const file = path.join(__dirname, 'public', req.url === '/' ? 'index.html' : path.normalize(req.url).replace(/^([.][.][/\\\\])+/, ''));\n  if (!file.startsWith(path.join(__dirname, 'public'))) { res.writeHead(403); return res.end(); }\n  fs.readFile(file, (err, data) => {\n    if (err) { res.writeHead(404); return res.end('Not found'); }\n    res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' });\n    res.end(data);\n  });\n}\nif (require.main === module) http.createServer(handler).listen(PORT, () => console.log('Listening on ' + PORT));\nmodule.exports = { handler };\n`,
      'public/index.html': `<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${n}</title></head><body style="font-family:system-ui;background:#080808;color:#f5f5f5;display:grid;place-content:center;min-height:100vh"><h1>${n}</h1><p>Node.js website berjalan.</p></body></html>\n`,
      'test/server.test.js': `const test = require('node:test');\nconst assert = require('node:assert');\nconst http = require('http');\nconst { handler } = require('../server');\ntest('health endpoint', async () => {\n  const srv = http.createServer(handler).listen(0);\n  const port = srv.address().port;\n  const body = await new Promise((r) => http.get('http://127.0.0.1:' + port + '/api/health', (res) => { let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => r(d)); }));\n  srv.close();\n  assert.deepStrictEqual(JSON.parse(body), { ok: true });\n});\n`,
      'README.md': readme(n, 'npm start\nnpm test', 'Website Node.js tanpa dependency.'), '.gitignore': gitignore,
    }),
  },
  'react-app': {
    name: 'React App', icon: 'atom', description: 'React + Vite',
    files: (n) => ({
      'package.json': JSON.stringify({ name: slug(n), private: true, version: '0.1.0', type: 'module', scripts: { dev: 'vite --host 127.0.0.1 --port $PORT'.replace(' --port $PORT', ''), build: 'vite build', preview: 'vite preview' }, dependencies: { react: '^18.3.1', 'react-dom': '^18.3.1' }, devDependencies: { vite: '^5.4.0', '@vitejs/plugin-react': '^4.3.1' } }, null, 2) + '\n',
      'vite.config.js': `import { defineConfig } from 'vite';\nimport react from '@vitejs/plugin-react';\nexport default defineConfig({ plugins: [react()], server: { port: Number(process.env.PORT) || 5173 } });\n`,
      'index.html': `<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${n}</title></head><body><div id="root"></div><script type="module" src="/src/main.jsx"></script></body></html>\n`,
      'src/main.jsx': `import React from 'react';\nimport { createRoot } from 'react-dom/client';\nimport App from './App.jsx';\nimport './index.css';\ncreateRoot(document.getElementById('root')).render(<App />);\n`,
      'src/App.jsx': `import { useState } from 'react';\nexport default function App() {\n  const [count, setCount] = useState(0);\n  return (<main className="hero"><h1>${n}</h1><button onClick={() => setCount((c) => c + 1)}>Count: {count}</button></main>);\n}\n`,
      'src/index.css': `body{margin:0;font-family:Inter,system-ui;background:#080808;color:#f5f5f5}.hero{min-height:100vh;display:grid;place-content:center;gap:16px;text-align:center}button{padding:12px 20px;border-radius:10px;border:0;background:#fff;font-weight:600}\n`,
      'README.md': readme(n, 'npm install\nnpm run dev', 'React + Vite.'), '.gitignore': gitignore,
    }),
  },
  'nextjs-app': {
    name: 'Next.js App', icon: 'triangle', description: 'Next.js App Router',
    files: (n) => ({
      'package.json': JSON.stringify({ name: slug(n), private: true, version: '0.1.0', scripts: { dev: 'next dev', build: 'next build', start: 'next start' }, dependencies: { next: '^14.2.5', react: '^18.3.1', 'react-dom': '^18.3.1' } }, null, 2) + '\n',
      'app/layout.js': `export const metadata = { title: '${n}' };\nexport default function RootLayout({ children }) {\n  return (<html lang="id"><body style={{ margin: 0, fontFamily: 'system-ui', background: '#080808', color: '#f5f5f5' }}>{children}</body></html>);\n}\n`,
      'app/page.js': `export default function Page() {\n  return (<main style={{ minHeight: '100vh', display: 'grid', placeContent: 'center' }}><h1>${n}</h1><p>Next.js App Router siap.</p></main>);\n}\n`,
      'app/api/health/route.js': `export function GET() { return Response.json({ ok: true }); }\n`,
      'next.config.mjs': `const nextConfig = {};\nexport default nextConfig;\n`,
      'README.md': readme(n, 'npm install\nnpm run dev', 'Next.js App Router.'), '.gitignore': gitignore,
    }),
  },
  'express-api': {
    name: 'Express API', icon: 'route', description: 'REST API Express.js + test',
    files: (n) => ({
      'package.json': JSON.stringify({ name: slug(n), version: '1.0.0', private: true, main: 'src/index.js', scripts: { start: 'node src/index.js', dev: 'node --watch src/index.js', test: 'node --test' }, dependencies: { express: '^4.19.2' } }, null, 2) + '\n',
      'src/app.js': `const express = require('express');\nconst app = express();\napp.use(express.json());\nconst items = [];\napp.get('/api/health', (_req, res) => res.json({ ok: true }));\napp.get('/api/items', (_req, res) => res.json(items));\napp.post('/api/items', (req, res) => {\n  if (!req.body || typeof req.body.name !== 'string' || !req.body.name.trim()) return res.status(422).json({ error: 'name wajib diisi' });\n  const item = { id: items.length + 1, name: req.body.name.trim() };\n  items.push(item);\n  res.status(201).json(item);\n});\nmodule.exports = app;\n`,
      'src/index.js': `const app = require('./app');\nconst PORT = process.env.PORT || 3000;\napp.listen(PORT, () => console.log('API listening on ' + PORT));\n`,
      'test/app.test.js': `const test = require('node:test');\nconst assert = require('node:assert');\nconst app = require('../src/app');\ntest('POST and GET items', async () => {\n  const srv = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });\n  const base = 'http://127.0.0.1:' + srv.address().port;\n  try {\n    const c = await fetch(base + '/api/items', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'a' }) });\n    assert.strictEqual(c.status, 201);\n    const l = await (await fetch(base + '/api/items')).json();\n    assert.strictEqual(l.length, 1);\n    const bad = await fetch(base + '/api/items', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });\n    assert.strictEqual(bad.status, 422);\n  } finally { srv.close(); }\n});\n`,
      '.env.example': 'PORT=3000\n',
      'README.md': readme(n, 'npm install\nnpm start\nnpm test', 'REST API Express.js.'), '.gitignore': gitignore,
    }),
  },
  'python-fastapi': {
    name: 'Python FastAPI', icon: 'zap', description: 'FastAPI + pytest',
    files: (n) => ({
      'main.py': `from fastapi import FastAPI\nfrom pydantic import BaseModel\n\napp = FastAPI(title="${n}")\nitems: list[dict] = []\n\n\nclass Item(BaseModel):\n    name: str\n\n\n@app.get("/api/health")\ndef health():\n    return {"ok": True}\n\n\n@app.post("/api/items", status_code=201)\ndef create_item(item: Item):\n    data = {"id": len(items) + 1, "name": item.name}\n    items.append(data)\n    return data\n`,
      'test_main.py': `from fastapi.testclient import TestClient\nfrom main import app\n\nclient = TestClient(app)\n\n\ndef test_health():\n    assert client.get("/api/health").json() == {"ok": True}\n`,
      'requirements.txt': 'fastapi>=0.111\nuvicorn>=0.30\nhttpx>=0.27\npytest>=8\n',
      'README.md': readme(n, 'pip install -r requirements.txt\nuvicorn main:app --reload\npytest', 'FastAPI API.'), '.gitignore': gitignore,
    }),
  },
  'php-website': {
    name: 'PHP Website', icon: 'file-code', description: 'Website PHP sederhana',
    files: (n) => ({
      'index.php': `<?php $title = '${n}'; $items = ['Cepat', 'Sederhana', 'Siap dikembangkan']; ?>\n<!doctype html>\n<html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title><?= htmlspecialchars($title) ?></title><link rel="stylesheet" href="style.css"></head>\n<body><main><h1><?= htmlspecialchars($title) ?></h1><ul><?php foreach ($items as $i): ?><li><?= htmlspecialchars($i) ?></li><?php endforeach; ?></ul></main></body></html>\n`,
      'style.css': 'body{font-family:system-ui;background:#080808;color:#f5f5f5;display:grid;place-content:center;min-height:100vh;margin:0}\n',
      'README.md': readme(n, 'php -S 127.0.0.1:8000', 'Website PHP.'), '.gitignore': gitignore,
    }),
  },
  'telegram-bot': {
    name: 'Telegram Bot', icon: 'send', description: 'Bot Telegram (Bot API, long polling, tanpa dependency)',
    files: (n) => ({
      'package.json': JSON.stringify({ name: slug(n), version: '1.0.0', private: true, scripts: { start: 'node bot.js', test: 'node --test' } }, null, 2) + '\n',
      'bot.js': `// Telegram Bot API (https://core.telegram.org/bots/api) via long polling\nconst TOKEN = process.env.TELEGRAM_BOT_TOKEN;\nconst API = 'https://api.telegram.org/bot' + TOKEN;\nfunction reply(text) {\n  if (text === '/start') return 'Halo! Saya ${n}. Kirim pesan apa saja.';\n  if (text === '/help') return 'Perintah: /start, /help';\n  return 'Kamu bilang: ' + text;\n}\nasync function poll(offset = 0) {\n  const r = await fetch(API + '/getUpdates?timeout=30&offset=' + offset).then((x) => x.json());\n  for (const u of r.result || []) {\n    offset = u.update_id + 1;\n    if (u.message?.text) await fetch(API + '/sendMessage', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ chat_id: u.message.chat.id, text: reply(u.message.text) }) });\n  }\n  return poll(offset);\n}\nif (require.main === module) { if (!TOKEN) { console.error('Set TELEGRAM_BOT_TOKEN'); process.exit(1); } poll().catch((e) => { console.error(e); process.exit(1); }); }\nmodule.exports = { reply };\n`,
      'test/bot.test.js': `const test = require('node:test');\nconst assert = require('node:assert');\nconst { reply } = require('../bot');\ntest('echo', () => assert.strictEqual(reply('hai'), 'Kamu bilang: hai'));\n`,
      '.env.example': 'TELEGRAM_BOT_TOKEN=\n',
      'README.md': readme(n, 'TELEGRAM_BOT_TOKEN=xxx npm start', 'Bot Telegram. Buat token lewat @BotFather.'), '.gitignore': gitignore,
    }),
  },
  'whatsapp-bot': {
    name: 'WhatsApp Bot', icon: 'message-circle', description: 'Bot WhatsApp Cloud API (webhook resmi Meta)',
    files: (n) => ({
      'package.json': JSON.stringify({ name: slug(n), version: '1.0.0', private: true, scripts: { start: 'node index.js', test: 'node --test' }, dependencies: { express: '^4.19.2' } }, null, 2) + '\n',
      'index.js': `// WhatsApp Cloud API webhook (https://developers.facebook.com/docs/whatsapp/cloud-api)\nconst express = require('express');\nconst app = express();\napp.use(express.json());\nconst { WHATSAPP_TOKEN, PHONE_NUMBER_ID, VERIFY_TOKEN } = process.env;\nfunction reply(text) { return text.toLowerCase() === 'halo' ? 'Halo dari ${n}!' : 'Pesan diterima: ' + text; }\napp.get('/webhook', (req, res) => {\n  if (req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === VERIFY_TOKEN) return res.send(req.query['hub.challenge']);\n  res.sendStatus(403);\n});\napp.post('/webhook', async (req, res) => {\n  const msg = req.body?.entry?.[0]?.changes?.[0]?.value?.messages?.[0];\n  if (msg?.text?.body) {\n    await fetch('https://graph.facebook.com/v20.0/' + PHONE_NUMBER_ID + '/messages', { method: 'POST', headers: { authorization: 'Bearer ' + WHATSAPP_TOKEN, 'content-type': 'application/json' },\n      body: JSON.stringify({ messaging_product: 'whatsapp', to: msg.from, text: { body: reply(msg.text.body) } }) }).catch(console.error);\n  }\n  res.sendStatus(200);\n});\nif (require.main === module) app.listen(process.env.PORT || 3000, () => console.log('Webhook ready'));\nmodule.exports = { app, reply };\n`,
      'test/reply.test.js': `const test = require('node:test');\nconst assert = require('node:assert');\nconst { reply } = require('../index');\ntest('reply', () => assert.match(reply('halo'), /Halo/));\n`,
      '.env.example': 'WHATSAPP_TOKEN=\nPHONE_NUMBER_ID=\nVERIFY_TOKEN=\nPORT=3000\n',
      'README.md': readme(n, 'npm install\nnpm start', 'Bot WhatsApp Cloud API.'), '.gitignore': gitignore,
    }),
  },
};

module.exports = {
  list: () => Object.entries(T).map(([id, t]) => ({ id, name: t.name, icon: t.icon, description: t.description, files: Object.keys(t.files('x')).length })),
  get: (id) => T[id],
};
