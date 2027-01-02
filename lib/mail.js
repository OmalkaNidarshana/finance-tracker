// Sends email through the SMTP service set in .env. Without it, the app works but sends nothing.
const nodemailer = require('nodemailer');

const { SMTP_URL, MAIL_FROM } = process.env;
const APP_URL = (process.env.APP_URL || '').replace(/\/+$/, ''); // links never use the request's Host header, which can be faked
const enabled = !!(SMTP_URL && MAIL_FROM && /^https?:\/\//.test(APP_URL));
const transport = enabled ? nodemailer.createTransport({ url: SMTP_URL, connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000 }) : null;

// Resolves to true once the mail service accepted the message, and never rejects.
// Public routes must not await it: a slow reply would reveal which addresses have an account.
async function send(to, subject, text, options = {}) {
  if (!enabled) return false;
  try {
    await transport.sendMail({ from: MAIL_FROM, to, subject, text: `${text}\n\nAnovex Finance\n${APP_URL}`, ...options });
    return true;
  } catch (e) {
    console.error('[anovex-finance] Email failed:', e.message);
    return false;
  }
}

module.exports = { enabled, send, APP_URL };
