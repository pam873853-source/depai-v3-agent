'use strict';
const path = require('path');
const { config, assertConfig } = require('./config');
const { migrate } = require('./db/migrate');
const { setBaseUrl } = require('./services/executorClient');
const { createApp } = require('./app');

async function main() {
  const problems = assertConfig();
  if (problems.length) { console.error('[depai] Konfigurasi tidak valid:\n - ' + problems.join('\n - ') + '\nLihat .env.example'); process.exit(1); }
  await migrate();
  console.log('[depai] schema.sql applied');
  if (!config.executor.url) {
    // Local/self-hosted: run the execution service in-process on loopback only.
    const { createExecutor } = require('../executor/server');
    const { app: ex, sandbox } = createExecutor({ root: config.executor.workspaces, token: config.executor.token, sandbox: config.executor.sandbox });
    await new Promise((r) => ex.listen(config.executor.port, '127.0.0.1', r));
    setBaseUrl(`http://127.0.0.1:${config.executor.port}`);
    console.log(`[depai] embedded executor on 127.0.0.1:${config.executor.port} (sandbox=${sandbox.mode}, root=${path.relative(process.cwd(), config.executor.workspaces) || '.'})`);
  }
  createApp().listen(config.port, () => console.log(`[depai] ${config.appUrl} (port ${config.port})`));
}
main().catch((e) => { console.error('[depai] gagal start:', e); process.exit(1); });
