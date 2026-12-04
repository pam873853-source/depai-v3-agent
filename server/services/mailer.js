'use strict';
const { config } = require('../config');
let transport = null;
function get() {
  if (!config.smtpUrl) return null;
  if (!transport) transport = require('nodemailer').createTransport(config.smtpUrl);
  return transport;
}
/** Returns {sent:boolean}. Without SMTP_URL in development the link is logged to the server console (never returned to the client). */
async function sendMail({ to, subject, text, html }) {
  const t = get();
  if (!t) {
    if (!config.isProd) console.log(`\n[mail:dev] To: ${to}\nSubject: ${subject}\n${text}\n`);
    return { sent: false };
  }
  await t.sendMail({ from: config.mailFrom, to, subject, text, html });
  return { sent: true };
}
module.exports = { sendMail, configured: () => !!config.smtpUrl };
