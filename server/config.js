'use strict';
require('dotenv').config();
const path = require('path');

const env = (k, d) => (process.env[k] === undefined || process.env[k] === '' ? d : process.env[k]);
const int = (k, d) => parseInt(env(k, d), 10);

const config = {
  env: env('NODE_ENV', 'development'),
  isProd: env('NODE_ENV', 'development') === 'production',
  port: int('PORT', 3000),
  appUrl: env('APP_URL', 'http://localhost:3000'),
  encryptionKey: env('ENCRYPTION_KEY', ''),
  sessionDays: int('SESSION_DAYS', 14),
  databaseUrl: env('DATABASE_URL', ''),
  databaseSsl: env('DATABASE_SSL', '') === 'true' || /sslmode=require|neon\.tech/.test(env('DATABASE_URL', '')),
  groqKey: env('GROQ_API_KEY', ''),
  // Override only for Groq-compatible gateways or the local test double used by tests/agent.test.js
  groqBase: env('GROQ_BASE_URL', 'https://api.groq.com/openai/v1'),
  // Built-in admin login (username + password from env only — never committed). Login form accepts this username.
  admin: { username: env('ADMIN_USERNAME', ''), password: env('ADMIN_PASSWORD', ''), email: env('ADMIN_EMAIL', 'admin@depai.local') },
  executor: {
    url: env('EXECUTOR_URL', ''),
    port: int('EXECUTOR_PORT', 4100),
    token: env('EXECUTOR_TOKEN', ''),
    workspaces: path.resolve(env('EXECUTOR_WORKSPACES', './.workspaces')),
    sandbox: env('EXECUTOR_SANDBOX', 'auto'),
  },
  opencode: {
    url: env('OPENCODE_URL', ''),
    username: env('OPENCODE_USERNAME', 'opencode'),
    password: env('OPENCODE_PASSWORD', ''),
    workspaces: env('OPENCODE_WORKSPACES', ''),
  },
  github: {
    clientId: env('GITHUB_CLIENT_ID', ''),
    clientSecret: env('GITHUB_CLIENT_SECRET', ''),
    callbackUrl: env('GITHUB_CALLBACK_URL', ''), // empty → derived from APP_URL / current domain
  },
  resend: { apiKey: env('RESEND_API_KEY', ''), baseUrl: env('RESEND_BASE_URL', 'https://api.resend.com') },
  // Must use a domain verified in Resend (onboarding@resend.dev only delivers to your own Resend account email).
  mailFrom: env('MAIL_FROM', 'DEPAI <onboarding@resend.dev>'),
  limits: {
    maxUploadMb: int('MAX_UPLOAD_MB', 50),
    maxUncompressedMb: int('MAX_UNCOMPRESSED_MB', 300),
    maxZipEntries: int('MAX_ZIP_ENTRIES', 5000),
    agentMaxIterations: int('AGENT_MAX_ITERATIONS', 30),
  },
};

function assertConfig() {
  const problems = [];
  if (!config.databaseUrl) problems.push('DATABASE_URL is not set');
  if (!/^[0-9a-f]{64}$/i.test(config.encryptionKey)) problems.push('ENCRYPTION_KEY must be 64 hex chars');
  if (!config.executor.token || config.executor.token.length < 16) problems.push('EXECUTOR_TOKEN must be >= 16 chars');
  return problems;
}

module.exports = { config, assertConfig };
