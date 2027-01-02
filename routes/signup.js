// Public sign-up with email confirmation, and password reset by email.
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const rateLimit = require('express-rate-limit');
const db = require('../db');
const mail = require('../lib/mail');

const HOUR = 60 * 60 * 1000;
const EMAIL = /^[^\s@<>(),;:"\\]+@[^\s@<>(),;:"\\]+\.[^\s@<>(),;:"\\]+$/;
const bad = (res, error) => res.status(400).json({ error });
// Only the hash is stored, so a copy of the database cannot be used to open these links
const hash = (token) => crypto.createHash('sha256').update(String(token || '')).digest('hex');
const newToken = () => crypto.randomBytes(32).toString('base64url');
const readEmail = (v) => { const s = String(v || '').trim().toLowerCase(); return s.length <= 254 && EMAIL.test(s) ? s : null; };
const passwordError = (p) => (typeof p !== 'string' || p.length < 8 ? 'The password must be at least 8 characters' : p.length > 200 ? 'The password is too long' : null);
const usernameTaken = (name) => !!db.prepare('SELECT 1 FROM users WHERE username = ?').get(name);
const userByEmail = (email) => db.prepare('SELECT id, username, disabled FROM users WHERE email = ?').get(email);

// Public sign-up skips the admin's approval, so it has to be switched on separately from email
const open = mail.enabled && process.env.PUBLIC_SIGNUP === 'true';

// People log in with their email. The username is only the short name shown in the app, made from the address.
function freeUsername(email) {
  let base = email.split('@')[0].replace(/[^A-Za-z0-9._-]/g, '').slice(0, 26);
  if (base.length < 3) base = `user-${base}`;
  let name = base;
  for (let i = 2; usernameTaken(name); i++) name = `${base}${i}`;
  return name;
}

// A link for choosing a new password. It works once, and a newer link replaces it.
function resetLink(userId, lifetime) {
  const token = newToken();
  db.prepare('INSERT OR REPLACE INTO password_resets (user_id, token_hash, expires) VALUES (?, ?, ?)').run(userId, hash(token), Date.now() + lifetime);
  return `${mail.APP_URL}/?reset=${token}`;
}

// Emails a temporary password with a link to replace it. Resolves to whether it was sent.
async function sendAccess(user, isNew) {
  if (!mail.enabled || !user.email) return false;
  const link = resetLink(user.id, 7 * 24 * HOUR);
  return mail.send(user.email, isNew ? 'Your Anovex Finance account is ready' : 'Your Anovex Finance password was reset',
    `${isNew ? 'Your access to Anovex Finance has been approved.' : 'The administrator reset your Anovex Finance password.'}

Email: ${user.email}
Temporary password: ${user.tempPassword}

Create your own password with this link. It works once, for 7 days:

${link}

You can also log in at ${mail.APP_URL} with the temporary password. You will be asked to choose a new one.`);
}

const limits = (max, keyGenerator) => rateLimit({
  windowMs: HOUR, max, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many attempts. Please try again later.' }, ...(keyGenerator && { keyGenerator, skipFailedRequests: true }) // a typo in the form is not an email sent
});

function removeExpired() {
  db.prepare('DELETE FROM signups WHERE expires < ?').run(Date.now());
  db.prepare('DELETE FROM password_resets WHERE expires < ?').run(Date.now());
}

function register(app) {
  const byIp = limits(20);
  const byEmail = limits(5, (req) => `email:${String((req.body || {}).email || '').trim().toLowerCase()}`); // nobody's inbox can be flooded
  const needsSignup = (req, res, next) => (open ? next() : res.status(404).json({ error: 'Sign-up is not open' }));
  const needsMail = (req, res, next) => (mail.enabled ? next() : res.status(404).json({ error: 'Password reset by email is not available' }));

  // The account is only created once the link in the email is opened.
  app.post('/api/signup', needsSignup, byIp, byEmail, (req, res) => {
    const b = req.body || {};
    const email = readEmail(b.email);
    if (!email) return bad(res, 'Enter a valid email address');
    if (passwordError(b.password)) return bad(res, passwordError(b.password));
    const passwordHash = bcrypt.hashSync(b.password, 10);
    const existing = userByEmail(email);
    if (existing) {
      // Same answer as for a new address, so nobody can test who has an account
      mail.send(email, 'You already have an Anovex Finance account', `Someone, probably you, tried to sign up with this address. Log in with this email address.\n\nIf you forgot your password, use "Forgot password?" on the login page. Otherwise you can ignore this email.`);
    } else {
      const token = newToken();
      db.prepare('INSERT OR REPLACE INTO signups (email, username, password_hash, token_hash, expires) VALUES (?, ?, ?, ?, ?)')
        .run(email, freeUsername(email), passwordHash, hash(token), Date.now() + 24 * HOUR);
      mail.send(email, 'Confirm your Anovex Finance account', `Open this link to confirm your email and create your account:\n\n${mail.APP_URL}/?confirm=${token}\n\nIt works for 24 hours. If you did not sign up, ignore this email.`);
    }
    res.json({ ok: true });
  });

  app.post('/api/signup/confirm', byIp, (req, res) => {
    const s = db.prepare('SELECT * FROM signups WHERE token_hash = ? AND expires >= ?').get(hash((req.body || {}).token), Date.now());
    if (!s) return bad(res, 'This link has expired or was already used. Try logging in, or sign up again.');
    db.transaction(() => {
      db.prepare('INSERT INTO users (username, email, password_hash) VALUES (?, ?, ?)').run(usernameTaken(s.username) ? freeUsername(s.email) : s.username, s.email, s.password_hash);
      db.prepare('DELETE FROM signups WHERE email = ?').run(s.email);
    })();
    res.json({ email: s.email });
  });

  app.post('/api/password/forgot', needsMail, byIp, byEmail, (req, res) => {
    const email = readEmail((req.body || {}).email);
    if (!email) return bad(res, 'Enter a valid email address');
    const u = userByEmail(email);
    if (u && !u.disabled) {
      mail.send(email, 'Reset your Anovex Finance password', `Open this link to choose a new password for ${email}:\n\n${resetLink(u.id, HOUR)}\n\nIt works once, for 1 hour. If you did not ask for this, ignore this email.`);
    }
    res.json({ ok: true });
  });

  app.post('/api/password/reset', byIp, (req, res) => {
    const { token, password } = req.body || {};
    if (passwordError(password)) return bad(res, passwordError(password));
    const r = db.prepare('SELECT user_id FROM password_resets WHERE token_hash = ? AND expires >= ?').get(hash(token), Date.now());
    if (!r) return bad(res, 'This link has expired or was already used. Ask for a new one.');
    db.transaction(() => {
      db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0, session_version = session_version + 1 WHERE id = ?').run(bcrypt.hashSync(password, 10), r.user_id);
      db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(r.user_id);
      db.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').run(r.user_id); // signed out everywhere
    })();
    res.json({ ok: true });
  });
}

module.exports = { register, removeExpired, readEmail, freeUsername, sendAccess, open };
