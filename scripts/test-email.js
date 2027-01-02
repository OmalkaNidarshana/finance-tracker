#!/usr/bin/env node
// Checks the email settings in .env by sending one message.
// Usage: node scripts/test-email.js you@example.com
require('dotenv').config();
const mail = require('../lib/mail');

const to = process.argv[2];
if (!to) { console.error('Usage: node scripts/test-email.js <address>'); process.exit(1); }
if (!mail.enabled) { console.error('Set SMTP_URL, MAIL_FROM and APP_URL (starting with https://) in .env first.'); process.exit(1); }
mail.send(to, 'Anovex Finance test email', 'Email is set up correctly.').then((ok) => {
  console.log(ok ? `Accepted for delivery to ${to}. Check the inbox, and the spam folder.` : 'Not sent. The reason is shown above.');
  process.exit(ok ? 0 : 1);
});
