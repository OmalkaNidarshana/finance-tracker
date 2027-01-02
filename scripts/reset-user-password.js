#!/usr/bin/env node
// Emergency recovery, run on the server: reset any user's password (e.g. the admin's own).
// Usage: node scripts/reset-user-password.js <email or username> "<newPassword>"
require('dotenv').config();
const bcrypt = require('bcryptjs');
const db = require('../db');

const [username, pwd] = process.argv.slice(2);
if (!username || !pwd || pwd.length < 8) {
  console.error('Usage: node scripts/reset-user-password.js <email or username> "<newPassword (min 8 chars)>"');
  process.exit(1);
}
const user = db.prepare('SELECT id FROM users WHERE email = ? OR username = ?').get(username.toLowerCase(), username);
if (!user) {
  console.error(`No user with the email or username "${username}".`);
  process.exit(1);
}
db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0, disabled = 0, session_version = session_version + 1 WHERE id = ?')
  .run(bcrypt.hashSync(pwd, 10), user.id);
console.log(`Password updated for "${username}". They are signed out everywhere and can log in with the new password.`);
