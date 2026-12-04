'use strict';
const { Pool } = require('pg');
const { config } = require('../config');

let pool;
function getPool() {
  if (!pool) {
    pool = new Pool({
      connectionString: config.databaseUrl,
      ssl: config.databaseSsl ? { rejectUnauthorized: true } : false,
      max: config.isProd ? 5 : 10, // keep small for serverless / Neon pooler
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 10000,
    });
    pool.on('error', (e) => console.error('[db] idle client error', e.message));
  }
  return pool;
}

/** Parameterized query helper — never interpolate user input into SQL. */
async function query(text, params = []) {
  return getPool().query(text, params);
}
async function one(text, params) { const r = await query(text, params); return r.rows[0] || null; }
async function many(text, params) { const r = await query(text, params); return r.rows; }

/** Run fn inside a transaction (BEGIN/COMMIT/ROLLBACK). */
async function tx(fn) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const res = await fn({
      query: (t, p) => client.query(t, p),
      one: async (t, p) => (await client.query(t, p)).rows[0] || null,
      many: async (t, p) => (await client.query(t, p)).rows,
    });
    await client.query('COMMIT');
    return res;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

async function health() {
  const t = Date.now();
  const r = await one('SELECT version() AS v, now() AS t, current_database() AS db');
  return { ok: true, latencyMs: Date.now() - t, version: r.v, database: r.db, neon: /neon/i.test(config.databaseUrl) };
}

module.exports = { query, one, many, tx, health, getPool };
