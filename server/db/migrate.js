'use strict';
// Applies schema.sql (single source of truth). Safe to re-run (idempotent).
const fs = require('fs');
const path = require('path');
const { getPool } = require('./pool');

async function migrate() {
  const sql = fs.readFileSync(path.join(__dirname, '..', '..', 'schema.sql'), 'utf8');
  const client = await getPool().connect();
  try {
    await client.query("SET client_min_messages TO WARNING");
    await client.query(sql); // schema.sql has its own BEGIN/COMMIT
  } finally { client.release(); }
}

if (require.main === module) {
  migrate().then(() => { console.log('[migrate] schema.sql applied'); process.exit(0); })
    .catch((e) => { console.error('[migrate] failed:', e.message); process.exit(1); });
}
module.exports = { migrate };
