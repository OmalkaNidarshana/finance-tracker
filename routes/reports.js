// Reports, CSV export, bank statement import and receipt photos.
const express = require('express');
const db = require('../db');
const { isDate, isMonth, today } = require('../lib/dates');
const { accountId } = require('./plan');
const plans = require('../lib/plans');
const { loansOf } = require('./loans');

// Text starting with = + - @ could run as a formula when the file is opened in Excel.
function csvCell(v) {
  if (typeof v === 'number') return String(v);
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function sendCsv(res, name, rows) {
  res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' });
  res.send('\uFEFF' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n')); // the BOM makes Excel read Sinhala/Tamil text correctly
}

function readRange(req, res) {
  const { from, to } = req.query;
  if (!isMonth(from) || !isMonth(to) || from > to) { res.status(400).json({ error: 'Choose a valid period' }); return null; }
  return { from: `${from}-01`, to: `${to}-31` };
}

// Marks rows already recorded. Two equal purchases on one day only count as
// duplicates as many times as they already exist.
function markDuplicates(uid, rows) {
  const count = db.prepare('SELECT COUNT(*) AS c FROM transactions WHERE user_id = ? AND txn_date = ? AND type = ? AND ABS(amount - ?) < 0.005');
  const left = new Map();
  return rows.map((r) => {
    const key = `${r.txn_date}|${r.type}|${r.amount.toFixed(2)}`;
    if (!left.has(key)) left.set(key, count.get(uid, r.txn_date, r.type, r.amount).c);
    const dup = left.get(key) > 0;
    if (dup) left.set(key, left.get(key) - 1);
    return dup;
  });
}
function readRows(body) {
  const rows = (body || {}).rows;
  if (!Array.isArray(rows) || !rows.length) return { error: 'No rows to import' };
  if (rows.length > 2000) return { error: 'Import at most 2,000 rows at a time' };
  const clean = [];
  for (const r of rows) {
    const row = { type: r && r.type, txn_date: r && r.txn_date, amount: Math.round(Number(r && r.amount) * 100) / 100, note: String((r && r.note) ?? '').slice(0, 200), category: String((r && r.category) ?? '').slice(0, 60) };
    if (!['income', 'expense'].includes(row.type) || !isDate(row.txn_date) || !(row.amount > 0) || !Number.isFinite(row.amount)) return { error: 'Some rows have an invalid date or amount' };
    clean.push(row);
  }
  return { rows: clean };
}

function register(app, requireAuth) {
  app.get('/api/reports', requireAuth, (req, res) => {
    const range = readRange(req, res);
    if (!range) return;
    res.json({
      months: db.prepare(`SELECT substr(txn_date, 1, 7) AS month, category, type, SUM(amount) AS total, COUNT(*) AS entries
        FROM transactions WHERE user_id = ? AND txn_date BETWEEN ? AND ? GROUP BY month, category, type ORDER BY month`).all(req.user.id, range.from, range.to)
    });
  });

  const entriesIn = (uid, range) => db.prepare(`SELECT t.txn_date, t.type, t.category, t.amount, a.name AS account, t.note FROM transactions t
    LEFT JOIN accounts a ON a.id = t.account_id WHERE t.user_id = ? AND t.txn_date BETWEEN ? AND ? ORDER BY t.txn_date, t.id`).all(uid, range.from, range.to);

  app.get('/api/reports/entries', requireAuth, (req, res) => {
    const range = readRange(req, res);
    if (range) res.json(entriesIn(req.user.id, range));
  });
  app.get('/api/export/entries.csv', requireAuth, (req, res) => {
    const range = readRange(req, res);
    if (!range) return;
    sendCsv(res, `anovex-entries-${req.query.from}-to-${req.query.to}.csv`, [['Date', 'Type', 'Category', 'Amount', 'Account', 'Note'],
      ...entriesIn(req.user.id, range).map((t) => [t.txn_date, t.type, t.category, t.amount, t.account, t.note])]);
  });
  app.get('/api/export/loans.csv', requireAuth, (req, res) => {
    sendCsv(res, `anovex-loans-${today()}.csv`, [['Kind', 'Name', 'Principal', 'Rate % a year', 'Start date', 'Next due', 'Principal left', 'Interest accrued', 'Total owed', 'Status', 'Notes'],
      ...loansOf(req.user.id).map((l) => [l.direction === 'borrowed' ? 'I owe' : 'Lent', l.borrower, l.principal, l.annual_rate, l.start_date,
        l.schedule && l.schedule.next ? l.schedule.next.date : '', l.calc.outstandingPrincipal, l.calc.accruedInterest, l.calc.totalOutstanding, l.status === 'closed' ? 'Settled' : 'Active', l.notes])]);
  });

  // ---------- Import ----------
  app.post('/api/import/check', requireAuth, (req, res) => {
    const { rows, error } = readRows(req.body);
    if (error) return res.status(400).json({ error });
    // Suggest the category used last time for the same description
    const past = db.prepare("SELECT category FROM transactions WHERE user_id = ? AND type = ? AND note = ? AND note <> '' ORDER BY id DESC LIMIT 1");
    const dups = markDuplicates(req.user.id, rows);
    res.json(rows.map((r, i) => ({ duplicate: dups[i], category: (past.get(req.user.id, r.type, r.note) || {}).category || null })));
  });
  app.post('/api/import', requireAuth, (req, res) => {
    const { rows, error } = readRows(req.body);
    if (error) return res.status(400).json({ error });
    if (rows.some((r) => !r.category)) return res.status(400).json({ error: 'Every row needs a category' });
    const account = accountId(req.body.account_id, req.user.id);
    if (account === undefined) return res.status(400).json({ error: 'Choose one of your accounts' });
    const add = db.prepare('INSERT INTO transactions (user_id, type, category, amount, txn_date, note, account_id) VALUES (?, ?, ?, ?, ?, ?, ?)');
    plans.withinLimit(req.user.id, () => {
      plans.count(req.user.id, rows.length);
      rows.forEach((r) => add.run(req.user.id, r.type, r.category, r.amount, r.txn_date, r.note, account));
    });
    res.json({ added: rows.length });
  });

  // ---------- Receipts (the browser shrinks photos to JPEG before sending) ----------
  const ownTxn = (req) => db.prepare('SELECT id FROM transactions WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  app.get('/api/transactions/:id/receipt', requireAuth, (req, res) => {
    const row = ownTxn(req) && db.prepare('SELECT image FROM receipts WHERE txn_id = ?').get(req.params.id);
    if (!row) return res.status(404).json({ error: 'No receipt' });
    res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, no-store' }).send(row.image);
  });
  app.put('/api/transactions/:id/receipt', requireAuth, express.raw({ type: 'image/jpeg', limit: '900kb' }), (req, res) => {
    if (!ownTxn(req)) return res.status(404).json({ error: 'Not found' });
    const b = req.body;
    if (!Buffer.isBuffer(b) || b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) return res.status(400).json({ error: 'The receipt must be a photo' });
    db.prepare('INSERT INTO receipts (txn_id, image) VALUES (?, ?) ON CONFLICT (txn_id) DO UPDATE SET image = excluded.image').run(req.params.id, b);
    res.json({ ok: true });
  });
  app.delete('/api/transactions/:id/receipt', requireAuth, (req, res) => {
    if (ownTxn(req)) db.prepare('DELETE FROM receipts WHERE txn_id = ?').run(req.params.id);
    res.json({ ok: true });
  });
}

module.exports = { register, csvCell };
