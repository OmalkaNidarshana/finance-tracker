#!/usr/bin/env node
// Usage: node scripts/set-password.js "yourNewPassword"
// Prints an APP_PASSWORD_HASH line to paste into your .env file.
const bcrypt = require('bcryptjs');

const pwd = process.argv[2];
if (!pwd || pwd.length < 6) {
  console.error('Usage: node scripts/set-password.js "yourPassword" (min 6 characters)');
  process.exit(1);
}

const hash = bcrypt.hashSync(pwd, 10);
console.log('\nAdd this line to your .env file:\n');
console.log(`APP_PASSWORD_HASH=${hash}\n`);
