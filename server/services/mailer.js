'use strict';
/**
 * Transactional email via the Resend HTTP API (https://resend.com/docs/api-reference/emails/send-email).
 * POST https://api.resend.com/emails  ·  Authorization: Bearer <RESEND_API_KEY>  ·  body {from,to,subject,text,html}
 * The key stays on the server (env RESEND_API_KEY); it is never sent to the browser or stored in the database.
 * Without a key in development the message is printed to the server log (never returned to the client).
 */
const { config } = require('../config');

const configured = () => !!config.resend.apiKey;

async function sendMail({ to, subject, text, html }) {
  if (!configured()) {
    if (!config.isProd) console.log(`\n[mail:dev] To: ${to}\nSubject: ${subject}\n${text}\n`);
    return { sent: false };
  }
  const res = await fetch(`${config.resend.baseUrl.replace(/\/$/, '')}/emails`, {
    method: 'POST',
    headers: { authorization: `Bearer ${config.resend.apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: config.mailFrom, to: Array.isArray(to) ? to : [to], subject, text, ...(html ? { html } : {}) }),
    signal: AbortSignal.timeout(15000),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(`Resend ${res.status}: ${body.message || body.name || res.statusText}`);
    err.status = res.status; throw err;
  }
  return { sent: true, id: body.id };
}

module.exports = { sendMail, configured };
