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
const { calculateLoan } = require('./interest');

const app = express();
const PORT = process.env.PORT || 3000;
const SESSION_SECRET = process.env.SESSION_SECRET || 'change-me-please-change-me';
const APP_PASSWORD_HASH = process.env.APP_PASSWORD_HASH; // only used once, to create the first admin
const ADMIN_USERNAME = (process.env.ADMIN_USERNAME || 'admin').trim();

// ---------- First run: create the admin account and adopt any pre-existing data ----------
(function bootstrapAdmin() {
  const count = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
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
app.use(express.json({ limit: '256kb' }));
app.use(cookieSession({
  name: 'ledger_session',
  secret: SESSION_SECRET,
  maxAge: 30 * 24 * 60 * 60 * 1000, // 30 days
  sameSite: 'lax',
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production' && process.env.DISABLE_SECURE_COOKIE !== '1'
}));

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false });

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
  const u = db.prepare('SELECT id, username, is_admin, disabled, must_change_password, session_version FROM users WHERE id = ?').get(s.userId);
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
  const u = username ? db.prepare('SELECT * FROM users WHERE username = ?').get(String(username).trim()) : null;
  const ok = bcrypt.compareSync(String(password || ''), u ? u.password_hash : DUMMY_HASH);
  if (!u || !ok || u.disabled) return res.status(401).json({ error: 'Incorrect username or password' });
  req.session = { userId: u.id, sv: u.session_version };
  res.json({ ok: true });
});

app.post('/api/logout', (req, res) => {
  req.session = null;
  res.json({ ok: true });
});

app.get('/api/me', (req, res) => {
  const u = loadSessionUser(req);
  if (!u) return res.json({ authed: false });
  res.json({ authed: true, username: u.username, isAdmin: !!u.is_admin, mustChangePassword: !!u.must_change_password });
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
  req.session = { userId: req.user.id, sv: newVersion }; // keep this device signed in, sign out the rest
  res.json({ ok: true });
});

// ---------- Admin: manage users ----------
app.get('/api/admin/users', requireAdmin, (req, res) => {
  const rows = db.prepare(`
    SELECT u.id, u.username, u.is_admin, u.disabled, u.must_change_password, u.created_at,
      (SELECT COUNT(*) FROM transactions t WHERE t.user_id = u.id) AS entries,
      (SELECT COUNT(*) FROM loans l WHERE l.user_id = u.id) AS loans
    FROM users u ORDER BY u.id`).all();
  res.json(rows);
});

app.post('/api/admin/users', requireAdmin, (req, res) => {
  const username = String((req.body || {}).username || '').trim();
  if (!/^[A-Za-z0-9._-]{3,32}$/.test(username)) {
    return res.status(400).json({ error: 'Username must be 3-32 characters: letters, numbers, . _ -' });
  }
  if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) {
    return res.status(400).json({ error: 'That username is already taken' });
  }
  const pw = tempPassword();
  const info = db.prepare('INSERT INTO users (username, password_hash, must_change_password) VALUES (?, ?, 1)')
    .run(username, bcrypt.hashSync(pw, 10));
  res.json({ id: info.lastInsertRowid, username, tempPassword: pw });
});

app.post('/api/admin/users/:id/reset', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (id === req.user.id) return res.status(400).json({ error: 'Use "Change password" for your own account' });
  const target = db.prepare('SELECT id, username FROM users WHERE id = ?').get(id);
  if (!target) return res.status(404).json({ error: 'User not found' });
  const pw = tempPassword();
  db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1, session_version = session_version + 1 WHERE id = ?')
    .run(bcrypt.hashSync(pw, 10), id);
  res.json({ username: target.username, tempPassword: pw });
});

app.post('/api/admin/users/:id/disabled', requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (id === req.user.id) return res.status(400).json({ error: 'You cannot disable your own account' });
  const target = db.prepare('SELECT id FROM users WHERE id = ?').get(id);
  if (!target) return res.status(404).json({ error: 'User not found' });
  const disabled = (req.body || {}).disabled ? 1 : 0;
  db.prepare('UPDATE users SET disabled = ?, session_version = session_version + 1 WHERE id = ?').run(disabled, id);
  res.json({ ok: true, disabled: !!disabled });
});

// ---------- Categories (shared defaults + the user's own) ----------
app.get('/api/categories', requireAuth, (req, res) => {
  const rows = db.prepare('SELECT id, name, type FROM categories WHERE user_id IS NULL OR user_id = ? ORDER BY type, name').all(req.user.id);
  res.json(rows);
});

app.post('/api/categories', requireAuth, (req, res) => {
  const { name, type } = req.body || {};
  if (!name || !['income', 'expense'].includes(type)) return res.status(400).json({ error: 'name and valid type required' });
  try {
    const info = db.prepare('INSERT INTO categories (name, type, user_id) VALUES (?, ?, ?)').run(name.trim(), type, req.user.id);
    res.json({ id: info.lastInsertRowid, name: name.trim(), type });
  } catch (e) {
    res.status(400).json({ error: 'Category already exists' });
  }
});

// ---------- Transactions ----------
app.get('/api/transactions', requireAuth, (req, res) => {
  const { month, type } = req.query; // month = YYYY-MM
  let query = 'SELECT * FROM transactions WHERE user_id = ?';
  const params = [req.user.id];
  if (month) { query += ' AND txn_date LIKE ?'; params.push(`${month}%`); }
  if (type) { query += ' AND type = ?'; params.push(type); }
  query += ' ORDER BY txn_date DESC, id DESC';
  res.json(db.prepare(query).all(...params));
});

app.post('/api/transactions', requireAuth, (req, res) => {
  const { type, category, amount, txn_date, note } = req.body || {};
  if (!['income', 'expense'].includes(type)) return res.status(400).json({ error: 'Invalid type' });
  const amt = Number(amount);
  if (!category || !amt || amt <= 0) return res.status(400).json({ error: 'category and positive amount required' });
  if (!txn_date) return res.status(400).json({ error: 'txn_date required' });
  const info = db.prepare('INSERT INTO transactions (user_id, type, category, amount, txn_date, note) VALUES (?, ?, ?, ?, ?, ?)')
    .run(req.user.id, type, category, amt, txn_date, note || '');
  res.json(db.prepare('SELECT * FROM transactions WHERE id = ?').get(info.lastInsertRowid));
});

app.put('/api/transactions/:id', requireAuth, (req, res) => {
  const { type, category, amount, txn_date, note } = req.body || {};
  const existing = db.prepare('SELECT * FROM transactions WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  db.prepare('UPDATE transactions SET type=?, category=?, amount=?, txn_date=?, note=? WHERE id=? AND user_id=?')
    .run(type || existing.type, category || existing.category, Number(amount) || existing.amount,
      txn_date || existing.txn_date, note ?? existing.note, req.params.id, req.user.id);
  res.json(db.prepare('SELECT * FROM transactions WHERE id = ?').get(req.params.id));
});

app.delete('/api/transactions/:id', requireAuth, (req, res) => {
  db.prepare('DELETE FROM transactions WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  res.json({ ok: true });
});

app.get('/api/summary', requireAuth, (req, res) => {
  const { month } = req.query;
  const like = month ? `${month}%` : `${new Date().toISOString().slice(0, 7)}%`;
  const uid = req.user.id;
  const income = db.prepare("SELECT COALESCE(SUM(amount),0) AS t FROM transactions WHERE user_id = ? AND type='income' AND txn_date LIKE ?").get(uid, like).t;
  const expense = db.prepare("SELECT COALESCE(SUM(amount),0) AS t FROM transactions WHERE user_id = ? AND type='expense' AND txn_date LIKE ?").get(uid, like).t;
  const byCategory = db.prepare('SELECT category, type, SUM(amount) AS total FROM transactions WHERE user_id = ? AND txn_date LIKE ? GROUP BY category, type ORDER BY total DESC').all(uid, like);
  res.json({ month: month || new Date().toISOString().slice(0, 7), income, expense, balance: income - expense, byCategory });
});

// ---------- Loans (money lent out) ----------
function loanWithCalc(loan) {
  const repayments = db.prepare('SELECT * FROM loan_repayments WHERE loan_id = ? ORDER BY repay_date ASC, id ASC').all(loan.id);
  const calc = calculateLoan(loan, repayments);
  return { ...loan, repayments, calc };
}
const getOwnLoan = (id, userId) => db.prepare('SELECT * FROM loans WHERE id = ? AND user_id = ?').get(id, userId);

app.get('/api/loans', requireAuth, (req, res) => {
  const loans = db.prepare('SELECT * FROM loans WHERE user_id = ? ORDER BY status ASC, created_at DESC').all(req.user.id);
  res.json(loans.map(loanWithCalc));
});

app.get('/api/loans/summary', requireAuth, (req, res) => {
  const loans = db.prepare("SELECT * FROM loans WHERE user_id = ? AND status = 'active'").all(req.user.id).map(loanWithCalc);
  const totalOutstanding = loans.reduce((s, l) => s + l.calc.totalOutstanding, 0);
  const totalPrincipal = loans.reduce((s, l) => s + l.calc.outstandingPrincipal, 0);
  const totalInterest = loans.reduce((s, l) => s + l.calc.accruedInterest, 0);
  res.json({
    activeLoans: loans.length,
    totalOutstanding: Math.round(totalOutstanding * 100) / 100,
    totalPrincipal: Math.round(totalPrincipal * 100) / 100,
    totalInterest: Math.round(totalInterest * 100) / 100
  });
});

app.get('/api/loans/:id', requireAuth, (req, res) => {
  const loan = getOwnLoan(req.params.id, req.user.id);
  if (!loan) return res.status(404).json({ error: 'Not found' });
  res.json(loanWithCalc(loan));
});

app.post('/api/loans', requireAuth, (req, res) => {
  const { borrower, principal, annual_rate, start_date, notes } = req.body || {};
  const p = Number(principal);
  const rate = Number(annual_rate || 0);
  if (!borrower || !p || p <= 0) return res.status(400).json({ error: 'borrower and positive principal required' });
  if (!start_date) return res.status(400).json({ error: 'start_date required' });
  const info = db.prepare('INSERT INTO loans (user_id, borrower, principal, annual_rate, start_date, notes) VALUES (?, ?, ?, ?, ?, ?)')
    .run(req.user.id, borrower.trim(), p, rate, start_date, notes || '');
  res.json(loanWithCalc(db.prepare('SELECT * FROM loans WHERE id = ?').get(info.lastInsertRowid)));
});

app.put('/api/loans/:id', requireAuth, (req, res) => {
  const existing = getOwnLoan(req.params.id, req.user.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const { borrower, principal, annual_rate, start_date, notes, status } = req.body || {};
  db.prepare('UPDATE loans SET borrower=?, principal=?, annual_rate=?, start_date=?, notes=?, status=? WHERE id=? AND user_id=?').run(
    borrower || existing.borrower,
    Number(principal) || existing.principal,
    annual_rate !== undefined ? Number(annual_rate) : existing.annual_rate,
    start_date || existing.start_date,
    notes ?? existing.notes,
    status || existing.status,
    req.params.id, req.user.id
  );
  res.json(loanWithCalc(db.prepare('SELECT * FROM loans WHERE id = ?').get(req.params.id)));
});

app.delete('/api/loans/:id', requireAuth, (req, res) => {
  db.prepare('DELETE FROM loans WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  res.json({ ok: true });
});

app.post('/api/loans/:id/repayments', requireAuth, (req, res) => {
  const loan = getOwnLoan(req.params.id, req.user.id);
  if (!loan) return res.status(404).json({ error: 'Loan not found' });
  const { amount, repay_date, note } = req.body || {};
  const amt = Number(amount);
  if (!amt || amt <= 0) return res.status(400).json({ error: 'positive amount required' });
  if (!repay_date) return res.status(400).json({ error: 'repay_date required' });
  db.prepare('INSERT INTO loan_repayments (loan_id, amount, repay_date, note) VALUES (?, ?, ?, ?)')
    .run(loan.id, amt, repay_date, note || '');

  const updated = loanWithCalc(db.prepare('SELECT * FROM loans WHERE id = ?').get(loan.id));
  if (updated.calc.isFullyRepaid && updated.status === 'active') {
    db.prepare("UPDATE loans SET status='closed' WHERE id=?").run(loan.id);
    updated.status = 'closed';
  }
  res.json(updated);
});

app.delete('/api/loans/:loanId/repayments/:repaymentId', requireAuth, (req, res) => {
  const loan = getOwnLoan(req.params.loanId, req.user.id);
  if (!loan) return res.status(404).json({ error: 'Loan not found' });
  db.prepare('DELETE FROM loan_repayments WHERE id = ? AND loan_id = ?').run(req.params.repaymentId, loan.id);
  db.prepare("UPDATE loans SET status='active' WHERE id=?").run(loan.id);
  res.json({ ok: true });
});

// ---------- Static frontend (PWA) ----------
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1d' }));
app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Not found' });
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`[anovex-finance] Anovex Finance running on http://localhost:${PORT}`);
});
