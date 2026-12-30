// Sends email through the SMTP service set in .env. Without it, public sign-up stays off.
const nodemailer = require('nodemailer');

const { SMTP_URL, MAIL_FROM } = process.env;
const APP_URL = (process.env.APP_URL || '').replace(/\/+$/, ''); // links never use the request's Host header, which can be faked
const enabled = !!(SMTP_URL && MAIL_FROM && /^https?:\/\//.test(APP_URL));
const transport = enabled ? nodemailer.createTransport(SMTP_URL) : null;

// Not awaited by the routes: a slow reply would reveal which addresses have an account.
function send(to, subject, text) {
  if (!enabled) return;
  transport.sendMail({ from: MAIL_FROM, to, subject, text: `${text}\n\nAnovex Finance\n${APP_URL}` })
    .catch((e) => console.error('[anovex-finance] Email failed:', e.message));
}

module.exports = { enabled, send, APP_URL };
