require('dotenv').config();
const express = require('express');
const path = require('path');
const helmet = require('helmet');
const compression = require('compression');
const cookieSession = require('cookie-session');
const rateLimit = require('express-rate-limit');
const bcrypt = require('bcryptjs');

const db = require('./db');

const app = express();
const PORT = process.env.PORT || 3000;
const SESSION_SECRET = process.env.SESSION_SECRET || 'change-me-please-change-me';
const APP_PASSWORD_HASH = process.env.APP_PASSWORD_HASH; // generated via scripts/set-password.js

if (!APP_PASSWORD_HASH) {
  console.error('\n[ledger] No APP_PASSWORD_HASH set in .env');
  console.error('[ledger] Run: node scripts/set-password.js "yourPassword" to generate one, then restart.\n');
}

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

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false });

function requireAuth(req, res, next) {
  if (req.session && req.session.authed) return next();
  return res.status(401).json({ error: 'Not authenticated' });
}

// ---------- Auth ----------
app.post('/api/login', loginLimiter, (req, res) => {
  const { password } = req.body || {};
  if (!APP_PASSWORD_HASH) return res.status(500).json({ error: 'Server has no password configured yet.' });
  if (!password || !bcrypt.compareSync(password, APP_PASSWORD_HASH)) {
    return res.status(401).json({ error: 'Incorrect password' });
  }
  req.session.authed = true;
  res.json({ ok: true });
});

app.post('/api/logout', (req, res) => {
  req.session = null;
  res.json({ ok: true });
});

app.get('/api/me', (req, res) => {
  res.json({ authed: !!(req.session && req.session.authed) });
});

// ---------- Categories ----------
app.get('/api/categories', requireAuth, (req, res) => {
  const rows = db.prepare('SELECT id, name, type FROM categories ORDER BY type, name').all();
  res.json(rows);
});

app.post('/api/categories', requireAuth, (req, res) => {
  const { name, type } = req.body || {};
  if (!name || !['income', 'expense'].includes(type)) return res.status(400).json({ error: 'name and valid type required' });
  try {
    const info = db.prepare('INSERT INTO categories (name, type) VALUES (?, ?)').run(name.trim(), type);
    res.json({ id: info.lastInsertRowid, name: name.trim(), type });
  } catch (e) {
    res.status(400).json({ error: 'Category already exists' });
  }
});

// ---------- Transactions ----------
app.get('/api/transactions', requireAuth, (req, res) => {
  const { month, type } = req.query; // month = YYYY-MM
  let query = 'SELECT * FROM transactions WHERE 1=1';
  const params = [];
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
  const info = db.prepare('INSERT INTO transactions (type, category, amount, txn_date, note) VALUES (?, ?, ?, ?, ?)')
    .run(type, category, amt, txn_date, note || '');
  res.json(db.prepare('SELECT * FROM transactions WHERE id = ?').get(info.lastInsertRowid));
});

app.put('/api/transactions/:id', requireAuth, (req, res) => {
  const { type, category, amount, txn_date, note } = req.body || {};
  const existing = db.prepare('SELECT * FROM transactions WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  db.prepare('UPDATE transactions SET type=?, category=?, amount=?, txn_date=?, note=? WHERE id=?')
    .run(type || existing.type, category || existing.category, Number(amount) || existing.amount,
      txn_date || existing.txn_date, note ?? existing.note, req.params.id);
  res.json(db.prepare('SELECT * FROM transactions WHERE id = ?').get(req.params.id));
});

app.delete('/api/transactions/:id', requireAuth, (req, res) => {
  db.prepare('DELETE FROM transactions WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

app.get('/api/summary', requireAuth, (req, res) => {
  const { month } = req.query;
  const like = month ? `${month}%` : `${new Date().toISOString().slice(0, 7)}%`;
  const income = db.prepare("SELECT COALESCE(SUM(amount),0) AS t FROM transactions WHERE type='income' AND txn_date LIKE ?").get(like).t;
  const expense = db.prepare("SELECT COALESCE(SUM(amount),0) AS t FROM transactions WHERE type='expense' AND txn_date LIKE ?").get(like).t;
  const byCategory = db.prepare("SELECT category, type, SUM(amount) AS total FROM transactions WHERE txn_date LIKE ? GROUP BY category, type ORDER BY total DESC").all(like);
  res.json({ month: month || new Date().toISOString().slice(0, 7), income, expense, balance: income - expense, byCategory });
});

// ---------- Loans (money lent out) ----------
const { calculateLoan } = require('./interest');

function loanWithCalc(loan) {
  const repayments = db.prepare('SELECT * FROM loan_repayments WHERE loan_id = ? ORDER BY repay_date ASC, id ASC').all(loan.id);
  const calc = calculateLoan(loan, repayments);
  return { ...loan, repayments, calc };
}

app.get('/api/loans', requireAuth, (req, res) => {
  const loans = db.prepare('SELECT * FROM loans ORDER BY status ASC, created_at DESC').all();
  res.json(loans.map(loanWithCalc));
});

app.get('/api/loans/summary', requireAuth, (req, res) => {
  const loans = db.prepare("SELECT * FROM loans WHERE status = 'active'").all().map(loanWithCalc);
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
  const loan = db.prepare('SELECT * FROM loans WHERE id = ?').get(req.params.id);
  if (!loan) return res.status(404).json({ error: 'Not found' });
  res.json(loanWithCalc(loan));
});

app.post('/api/loans', requireAuth, (req, res) => {
  const { borrower, principal, annual_rate, start_date, notes } = req.body || {};
  const p = Number(principal);
  const rate = Number(annual_rate || 0);
  if (!borrower || !p || p <= 0) return res.status(400).json({ error: 'borrower and positive principal required' });
  if (!start_date) return res.status(400).json({ error: 'start_date required' });
  const info = db.prepare('INSERT INTO loans (borrower, principal, annual_rate, start_date, notes) VALUES (?, ?, ?, ?, ?)')
    .run(borrower.trim(), p, rate, start_date, notes || '');
  res.json(loanWithCalc(db.prepare('SELECT * FROM loans WHERE id = ?').get(info.lastInsertRowid)));
});

app.put('/api/loans/:id', requireAuth, (req, res) => {
  const existing = db.prepare('SELECT * FROM loans WHERE id = ?').get(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Not found' });
  const { borrower, principal, annual_rate, start_date, notes, status } = req.body || {};
  db.prepare('UPDATE loans SET borrower=?, principal=?, annual_rate=?, start_date=?, notes=?, status=? WHERE id=?').run(
    borrower || existing.borrower,
    Number(principal) || existing.principal,
    annual_rate !== undefined ? Number(annual_rate) : existing.annual_rate,
    start_date || existing.start_date,
    notes ?? existing.notes,
    status || existing.status,
    req.params.id
  );
  res.json(loanWithCalc(db.prepare('SELECT * FROM loans WHERE id = ?').get(req.params.id)));
});

app.delete('/api/loans/:id', requireAuth, (req, res) => {
  db.prepare('DELETE FROM loans WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

app.post('/api/loans/:id/repayments', requireAuth, (req, res) => {
  const loan = db.prepare('SELECT * FROM loans WHERE id = ?').get(req.params.id);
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
  db.prepare('DELETE FROM loan_repayments WHERE id = ? AND loan_id = ?').run(req.params.repaymentId, req.params.loanId);
  db.prepare("UPDATE loans SET status='active' WHERE id=?").run(req.params.loanId);
  res.json({ ok: true });
});

// ---------- Static frontend (PWA) ----------
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1d' }));
app.get('*', (req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Not found' });
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`[ledger] Finance tracker running on http://localhost:${PORT}`);
});
