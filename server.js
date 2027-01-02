require('dotenv').config();
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const helmet = require('helmet');
const compression = require('compression');
const cookieSession = require('cookie-session');
const rateLimit = require('express-rate-limit');
const bcrypt = require('bcryptjs');

const db = require('./db');
const loans = require('./routes/loans');
const plan = require('./routes/plan');
const reports = require('./routes/reports');
const signup = require('./routes/signup');
const access = require('./routes/access');
const demo = require('./lib/demo');
const { deleteOwned } = require('./lib/owned');
const plans = require('./lib/plans');
const mail = require('./lib/mail');
const { runRecurring } = require('./lib/recurring');
const { sendReminders } = require('./lib/push');
const { today, isDate } = require('./lib/dates');

const app = express();
const PORT = process.env.PORT || 3000;
const APP_PASSWORD_HASH = process.env.APP_PASSWORD_HASH; // only used once, to create the first admin
const ADMIN_USERNAME = (process.env.ADMIN_USERNAME || 'admin').trim();

// ---------- Session secret ----------
// Never fall back to a value that is published in the code: anyone could forge an admin login with it.
// Without a real secret in .env, make a random one and keep it in the database.
function sessionSecret() {
  const fromEnv = (process.env.SESSION_SECRET || '').trim();
  if (fromEnv && fromEnv !== 'change-this-to-a-long-random-string') return fromEnv; // the .env.example placeholder
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('session_secret', ?)").run(crypto.randomBytes(32).toString('hex'));
  console.log('[anovex-finance] SESSION_SECRET is not set in .env, using a random one kept in the database.');
  return db.prepare("SELECT value FROM settings WHERE key = 'session_secret'").get().value;
}

// ---------- First run: create the admin account and adopt any pre-existing data ----------
(function bootstrapAdmin() {
  const count = db.prepare('SELECT COUNT(*) AS c FROM users WHERE is_demo = 0').get().c;
  if (count === 0) {
    if (!APP_PASSWORD_HASH) {
      console.error('\n[anovex-finance] No users exist and APP_PASSWORD_HASH is not set in .env');
      console.error('[anovex-finance] Run: node scripts/set-password.js "yourPassword", put the hash in .env, then restart.\n');
      return;
    }
    db.prepare('INSERT INTO users (username, password_hash, is_admin) VALUES (?, ?, 1)').run(ADMIN_USERNAME, APP_PASSWORD_HASH);
    console.log(`[anovex-finance] Created admin account "${ADMIN_USERNAME}" (same password as before).`);
  }
  // Rows from the old single-user version have no owner: give them to the first admin.
  const admin = db.prepare('SELECT id FROM users WHERE is_admin = 1 ORDER BY id LIMIT 1').get();
  if (admin) {
    const t = db.prepare('UPDATE transactions SET user_id = ? WHERE user_id IS NULL').run(admin.id).changes;
    const l = db.prepare('UPDATE loans SET user_id = ? WHERE user_id IS NULL').run(admin.id).changes;
    if (t || l) console.log(`[anovex-finance] Assigned ${t} existing entries and ${l} loans to admin "${ADMIN_USERNAME}".`);
  }
})();

app.set('trust proxy', 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(compression());
app.use('/api/import', express.json({ limit: '900kb' })); // bank statements are bigger than ordinary requests
app.use(express.json({ limit: '256kb' }));
app.use(cookieSession({
  name: 'ledger_session',
  secret: sessionSecret(),
  maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
  sameSite: 'lax',
  httpOnly: true
  // "secure" is left out on purpose: the cookie is then marked secure whenever the request came over
  // HTTPS (directly or through the proxy), and logging in over plain HTTP still works.
}));

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many attempts. Please try again later.' } });

// ---------- Auth helpers ----------
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10); // keeps timing the same for unknown usernames
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
function tempPassword() {
  let s = '';
  for (let i = 0; i < 12; i++) s += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return s;
}

function loadSessionUser(req) {
  const s = req.session;
  if (!s || !s.userId) return null;
  const u = db.prepare('SELECT id, username, email, is_admin, is_demo, disabled, must_change_password, session_version FROM users WHERE id = ?').get(s.userId);
  if (!u || u.disabled || u.session_version !== s.sv) return null;
  return u;
}

// While a temporary password is in force, only these routes work.
const ALLOWED_WHEN_MUST_CHANGE = new Set(['/api/me', '/api/me/password', '/api/logout']);

function requireAuth(req, res, next) {
  const u = loadSessionUser(req);
  if (!u) { req.session = null; return res.status(401).json({ error: 'Not authenticated' }); }
  if (u.must_change_password && !ALLOWED_WHEN_MUST_CHANGE.has(req.path)) {
    return res.status(403).json({ error: 'Please set a new password first', mustChangePassword: true });
  }
  if (u.is_demo && !demo.allows(req)) return res.status(403).json({ error: 'This demo is read-only. Request access to use it with your own records.', demo: true });
  req.user = u;
  next();
}

function requireAdmin(req, res, next) {
  requireAuth(req, res, () => {
    if (!req.user.is_admin) return res.status(403).json({ error: 'Admin only' });
    next();
  });
}

// ---------- Auth routes ----------
app.post('/api/login', loginLimiter, (req, res) => {
  const { username, password } = req.body || {};
  // People log in with their email. Usernames still work, for accounts that have no email yet.
  const name = String(username || '').trim();
  const u = db.prepare('SELECT * FROM users WHERE email = ?').get(name.toLowerCase()) || db.prepare('SELECT * FROM users WHERE username = ?').get(name);
  const ok = bcrypt.compareSync(String(password || ''), u ? u.password_hash : DUMMY_HASH);
  if (!u || !ok || u.disabled) return res.status(401).json({ error: 'Incorrect email or password' });
  req.session = { userId: u.id, sv: u.session_version };
  res.json({ ok: true });
});

// Opens the shared read-only demo, no account needed
const demoLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false, message: { error: 'Too many attempts. Please try again later.' } });
app.post('/api/demo', demoLimiter, (req, res) => {
  const { session_version: sv, id } = db.prepare('SELECT id, session_version FROM users WHERE id = ?').get(demo.open());
  req.session = { userId: id, sv };
  res.json({ ok: true });
});

app.post('/api/logout', (req, res) => {
  req.session = null;
  res.json({ ok: true });
});

app.get('/api/me', (req, res) => {
  const u = loadSessionUser(req);
  if (!u) return res.json({ authed: false });
  if (u.is_demo) { demo.open(); return res.json({ authed: true, username: 'Guest', isAdmin: false, isDemo: true, mustChangePassword: false }); }
  if (!u.must_change_password) runRecurring(u.id); // the app asks for this on opening, so entries due today are ready
  res.json({ authed: true, username: u.username, email: u.email, isAdmin: !!u.is_admin, mustChangePassword: !!u.must_change_password });
});

app.post('/api/me/password', requireAuth, (req, res) => {
  const { current, next } = req.body || {};
  const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user.id);
  if (!bcrypt.compareSync(String(current || ''), row.password_hash)) return res.status(400).json({ error: 'Current password is incorrect' });
  if (!next || String(next).length < 8) return res.status(400).json({ error: 'New password must be at least 8 characters' });
  if (next === current) return res.status(400).json({ error: 'New password must be different' });
  const newVersion = req.user.session_version + 1;
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0, session_version = ? WHERE id = ?')
    .run(bcrypt.hashSync(String(next), 10), newVersion, req.user.id);
  db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(req.user.id); // an emailed link must not work after this
  req.session = { userId: req.user.id, sv: newVersion }; // keep this device signed in, sign out the rest
  res.json({ ok: true });
});

// ---------- Admin: manage users ----------
app.get('/api/admin/users', requireAdmin, (req, res) => {
  const rows = db.prepare(`
    SELECT u.id, u.username, u.is_admin, u.disabled, u.must_change_password, u.created_at, u.email,
      (SELECT COUNT(*) FROM transactions t WHERE t.user_id = u.id) AS entries,
      (SELECT COUNT(*) FROM loans l WHERE l.user_id = u.id) AS loans
    FROM users u WHERE u.is_demo = 0 ORDER BY u.id`).all();
  res.json(rows.map((u) => ({ ...u, plan: plans.planOf(u.id) })));
});

// Until payments are connected, the admin sets paid plans here.
app.post('/api/admin/users/:id/plan', requireAdmin, (req, res) => {
  const { plan: id, until } = req.body || {};
  const target = db.prepare('SELECT id, is_admin FROM users WHERE id = ? AND is_demo = 0').get(req.params.id);
  if (!target) return res.status(404).json({ error: 'User not found' });
  if (target.is_admin) return res.status(400).json({ error: 'The admin account is always unlimited' });
  if (!plans.byId(id)) return res.status(400).json({ error: 'Choose a plan' });
  if (until && (!isDate(until) || until < today())) return res.status(400).json({ error: 'The last day cannot be in the past' });
  plans.setPlan(target.id, id, id === 'free' ? null : until || null);
  res.json(plans.planOf(target.id));
});

const emailTaken = (email) => !!db.prepare('SELECT 1 FROM users WHERE email = ?').get(email);

// Returns { error }, or the new person with a temporary password. Also used when an access request is approved.
function createUser(address) {
  const email = signup.readEmail(address);
  if (!email) return { error: 'Enter a valid email address' };
  if (emailTaken(email)) return { error: `${email} already has an account` };
  const username = signup.freeUsername(email);
  const pw = tempPassword();
  const info = db.prepare('INSERT INTO users (username, email, password_hash, must_change_password) VALUES (?, ?, ?, 1)')
    .run(username, email, bcrypt.hashSync(pw, 10));
  db.prepare('DELETE FROM signups WHERE email = ?').run(email); // a sign-up waiting for the same address is no longer needed
  return { id: info.lastInsertRowid, username, email, tempPassword: pw };
}
app.post('/api/admin/users', requireAdmin, async (req, res) => {
  const made = createUser((req.body || {}).email);
  if (made.error) return res.status(400).json(made);
  res.json({ ...made, emailed: await signup.sendAccess(made, true) });
});

// Adds or changes the email a person logs in with, also for the admin's own account
app.post('/api/admin/users/:id/email', requireAdmin, (req, res) => {
  const target = db.prepare('SELECT id, email FROM users WHERE id = ? AND is_demo = 0').get(req.params.id);
  if (!target) return res.status(404).json({ error: 'User not found' });
  const email = signup.readEmail((req.body || {}).email);
  if (!email) return res.status(400).json({ error: 'Enter a valid email address' });
  if (email !== target.email) {
    if (emailTaken(email)) return res.status(400).json({ error: `${email} already has an account` });
    db.transaction(() => {
      db.prepare('UPDATE users SET email = ? WHERE id = ?').run(email, target.id);
      db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(target.id); // links sent to the old address stop working
      db.prepare('DELETE FROM signups WHERE email = ?').run(email);
    })();
  }
  res.json({ email });
});

app.post('/api/admin/users/:id/reset', requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (id === req.user.id) return res.status(400).json({ error: 'Use "Change password" for your own account' });
  const target = db.prepare('SELECT id, username, email FROM users WHERE id = ? AND is_demo = 0').get(id);
  if (!target) return res.status(404).json({ error: 'User not found' });
  const pw = tempPassword();
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1, session_version = session_version + 1 WHERE id = ?')
    .run(bcrypt.hashSync(pw, 10), id);
  db.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').run(id); // signed out everywhere, so stop notifications too
  db.prepare('DELETE FROM password_resets WHERE user_id = ?').run(id); // older links stop working
  const user = { ...target, tempPassword: pw };
  res.json({ ...user, emailed: await signup.sendAccess(user, false) });
});

app.post('/api/admin/users/:id/disabled', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (id === req.user.id) return res.status(400).json({ error: 'You cannot disable your own account' });
  const target = db.prepare('SELECT id FROM users WHERE id = ? AND is_demo = 0').get(id);
  if (!target) return res.status(404).json({ error: 'User not found' });
  const disabled = (req.body || {}).disabled ? 1 : 0;
  db.prepare('UPDATE users SET disabled = ?, session_version = session_version + 1 WHERE id = ?').run(disabled, id);
  res.json({ ok: true, disabled: !!disabled });
});

// Permanently removes a person and everything they recorded
app.delete('/api/admin/users/:id', requireAdmin, (req, res) => {
  const target = db.prepare('SELECT id, username, email, is_admin FROM users WHERE id = ? AND is_demo = 0').get(req.params.id);
  if (!target) return res.status(404).json({ error: 'User not found' });
  if (target.is_admin) return res.status(400).json({ error: 'The admin account cannot be deleted' });
  if (String((req.body || {}).username || '').trim().toLowerCase() !== target.username.toLowerCase()) {
    return res.status(400).json({ error: 'The username does not match' });
  }
  db.pragma('secure_delete = ON'); // overwrite the data in the file instead of only marking it as free
  try {
    db.transaction(() => {
      deleteOwned(target.id);
      if (target.email) for (const table of ['signups', 'access_requests']) db.prepare(`DELETE FROM ${table} WHERE email = ?`).run(target.email);
      db.prepare('DELETE FROM users WHERE id = ?').run(target.id);
    })();
    db.pragma('wal_checkpoint(TRUNCATE)');
  } finally { db.pragma('secure_delete = OFF'); }
  res.json({ ok: true });
});

// ---------- Categories (shared defaults + the user's own) ----------
app.get('/api/categories', requireAuth, (req, res) => {
  const rows = db.prepare('SELECT id, name, type, user_id IS NOT NULL AS own FROM categories WHERE user_id IS NULL OR user_id = ? ORDER BY type, name').all(req.user.id);
  res.json(rows);
});

app.post('/api/categories', requireAuth, (req, res) => {
  const { name, type } = req.body || {};
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 60 || !['income', 'expense'].includes(type)) return res.status(400).json({ error: 'name and valid type required' });
  if (db.prepare('SELECT 1 FROM categories WHERE name = ? COLLATE NOCASE AND (user_id IS NULL OR user_id = ?)').get(name.trim(), req.user.id)) {
    return res.status(400).json({ error: 'Category already exists' });
  }
  try {
    const info = db.prepare('INSERT INTO categories (name, type, user_id) VALUES (?, ?, ?)').run(name.trim(), type, req.user.id);
    res.json({ id: info.lastInsertRowid, name: name.trim(), type });
  } catch (e) {
    res.status(400).json({ error: 'Category already exists' });
  }
});

// Entries keep the category name, so removing a category never changes past records.
app.delete('/api/categories/:id', requireAuth, (req, res) => {
  db.prepare('DELETE FROM categories WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  res.json({ ok: true });
});

// ---------- Transactions ----------
const TXN = 'SELECT t.*, EXISTS (SELECT 1 FROM receipts r WHERE r.txn_id = t.id) AS has_receipt FROM transactions t';
app.get('/api/transactions', requireAuth, (req, res) => {
  const { month, type } = req.query; // month = YYYY-MM
  let query = `${TXN} WHERE user_id = ?`;
  const params = [req.user.id];
  if (month) { query += ' AND txn_date LIKE ?'; params.push(`${month}%`); }
  if (type) { query += ' AND type = ?'; params.push(type); }
  query += ' ORDER BY txn_date DESC, id DESC';
  res.json(db.prepare(query).all(...params));
});

app.post('/api/transactions', requireAuth, (req, res) => {
  const { type, category, amount, txn_date, note, account_id } = req.body || {};
  if (!['income', 'expense'].includes(type)) return res.status(400).json({ error: 'Invalid type' });
  const amt = Number(amount);
  if (!category || !amt || amt <= 0) return res.status(400).json({ error: 'category and positive amount required' });
  if (!isDate(txn_date)) return res.status(400).json({ error: 'txn_date required' });
  const account = plan.accountId(account_id, req.user.id);
  if (account === undefined) return res.status(400).json({ error: 'Choose one of your accounts' });
  const info = plans.withinLimit(req.user.id, () => {
    plans.count(req.user.id);
    return db.prepare('INSERT INTO transactions (user_id, type, category, amount, txn_date, note, account_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(req.user.id, type, category, amt, txn_date, note || '', account);
  });
  res.json(db.prepare(`${TXN} WHERE id = ?`).get(info.lastInsertRowid));
});

app.put('/api/transactions/:id', requireAuth, (req, res) => {
  const { type, category, amount, txn_date, note, account_id } = req.body || {};
  const existing = db.prepare('SELECT * FROM transactions WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  if (type !== undefined && !['income', 'expense'].includes(type)) return res.status(400).json({ error: 'Invalid type' });
  if (amount !== undefined && !(Number(amount) > 0 && Number.isFinite(Number(amount)))) return res.status(400).json({ error: 'Enter an amount above zero' });
  if (txn_date && !isDate(txn_date)) return res.status(400).json({ error: 'Enter a valid date' });
  const account = account_id === undefined ? existing.account_id : plan.accountId(account_id, req.user.id);
  if (account === undefined) return res.status(400).json({ error: 'Choose one of your accounts' });
  const changed = (value, old) => value !== undefined && value !== old;
  if (existing.repayment_id && (changed(type, existing.type) || changed(txn_date, existing.txn_date) || (amount !== undefined && Number(amount) !== existing.amount))) {
    return res.status(400).json({ error: 'This entry comes from a loan payment. Change the payment on the Loans page instead.' });
  }
  db.prepare('UPDATE transactions SET type=?, category=?, amount=?, txn_date=?, note=?, account_id=? WHERE id=? AND user_id=?')
    .run(type ?? existing.type, category || existing.category, amount === undefined ? existing.amount : Number(amount),
      txn_date || existing.txn_date, note ?? existing.note, account, req.params.id, req.user.id);
  res.json(db.prepare(`${TXN} WHERE id = ?`).get(req.params.id));
});

app.delete('/api/transactions/:id', requireAuth, (req, res) => {
  db.transaction(() => {
    // If it was made from a loan payment, stop that payment from adding it again
    db.prepare('UPDATE loan_repayments SET track_interest = 0 WHERE id = (SELECT repayment_id FROM transactions WHERE id = ? AND user_id = ?)').run(req.params.id, req.user.id);
    db.prepare('DELETE FROM transactions WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  })();
  res.json({ ok: true });
});

app.get('/api/summary', requireAuth, (req, res) => {
  const { month } = req.query;
  const like = month ? `${month}%` : `${today().slice(0, 7)}%`;
  const uid = req.user.id;
  const income = db.prepare("SELECT COALESCE(SUM(amount),0) AS t FROM transactions WHERE user_id = ? AND type='income' AND txn_date LIKE ?").get(uid, like).t;
  const expense = db.prepare("SELECT COALESCE(SUM(amount),0) AS t FROM transactions WHERE user_id = ? AND type='expense' AND txn_date LIKE ?").get(uid, like).t;
  const byCategory = db.prepare('SELECT category, type, SUM(amount) AS total FROM transactions WHERE user_id = ? AND txn_date LIKE ? GROUP BY category, type ORDER BY total DESC').all(uid, like);
  res.json({ month: month || today().slice(0, 7), income, expense, balance: income - expense, byCategory });
});

// ---------- Loans, planning, reports ----------
loans.register(app, requireAuth);
plan.register(app, requireAuth);
reports.register(app, requireAuth);
signup.register(app);
access.register(app, requireAdmin, createUser);

// ---------- Subscription plans ----------
app.get('/api/plans', (req, res) => res.json({ signup: signup.open, reset: mail.enabled, plans: plans.PLANS }));
app.get('/api/plan', requireAuth, (req, res) => res.json(plans.planOf(req.user.id)));

// ---------- Static frontend (PWA) ----------
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1d' }));
app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Not found' });
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Over the plan's limit: nothing was saved, tell the person why
app.use((err, req, res, next) => {
  if (err.status !== 402) return next(err);
  res.status(402).json({ error: err.message, limitReached: true });
});

// ---------- Hourly jobs: recurring entries and loan reminders ----------
function hourly() {
  try { runRecurring(); } catch (e) { console.error('[anovex-finance] Recurring entries failed:', e.message); }
  signup.removeExpired();
  sendReminders(loans.loansOf).catch((e) => console.error('[anovex-finance] Reminders failed:', e.message));
}
hourly();
setInterval(hourly, 60 * 60 * 1000);

app.listen(PORT, () => {
  console.log(`[anovex-finance] Anovex Finance running on http://localhost:${PORT}`);
});
