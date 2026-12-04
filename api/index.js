'use strict';
// Vercel serverless entry. Requires EXECUTOR_URL (separate execution service) and DATABASE_URL (Neon).
// Run `npm run db:migrate` once against Neon before deploying.
const { createApp } = require('../server/app');
module.exports = createApp();
