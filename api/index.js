'use strict';
// Vercel serverless entry. Requires DATABASE_URL (Neon) and EXECUTOR_URL + EXECUTOR_TOKEN
// (separate execution service — Vercel cannot run a persistent sandbox/terminal).
// schema.sql is idempotent and applied once per cold start, so new tables/columns exist after a redeploy.
const { createApp } = require('../server/app');
const { migrate } = require('../server/db/migrate');
const { assertConfig } = require('../server/config');

const app = createApp();
let ready = null;
function ensureReady() {
  if (!ready) {
    const problems = assertConfig();
    if (problems.length) console.error('[depai] konfigurasi tidak lengkap:\n - ' + problems.join('\n - '));
    ready = migrate().then(() => console.log('[depai] schema.sql applied'))
      .catch((e) => { console.error('[depai] migrate gagal:', e.message); ready = null; });
  }
  return ready;
}
module.exports = async (req, res) => { await ensureReady(); return app(req, res); };
