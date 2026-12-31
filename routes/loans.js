// Loans: money lent out (direction 'lent') and money owed (direction 'borrowed').
const db = require('../db');
const { calculateLoan } = require('../interest');
const { loanSchedule } = require('../lib/schedule');
const { today, isDate } = require('../lib/dates');
const plans = require('../lib/plans');

function loanWithCalc(loan) {
  const repayments = db.prepare('SELECT * FROM loan_repayments WHERE loan_id = ? ORDER BY repay_date ASC, id ASC').all(loan.id);
  const { breakdown, ...calc } = calculateLoan(loan, repayments, today());
  return {
    ...loan,
    repayments: repayments.map((r) => ({ ...r, ...breakdown.find((b) => b.id === r.id) })),
    calc,
    schedule: loanSchedule(loan, repayments, today())
  };
}
const getOwnLoan = (id, userId) => db.prepare('SELECT * FROM loans WHERE id = ? AND user_id = ?').get(id, userId);
const loansOf = (userId) => db.prepare('SELECT * FROM loans WHERE user_id = ? ORDER BY status ASC, created_at DESC, id DESC').all(userId).map(loanWithCalc);

// After any change to a loan or its payments: settle or reopen it, and keep the
// income/expense entries made from its interest in step. Returns the fresh loan.
function refreshLoan(id, keepStatus) {
  let loan = loanWithCalc(db.prepare('SELECT * FROM loans WHERE id = ?').get(id));
  if (!keepStatus) {
    const status = loan.calc.isFullyRepaid ? 'closed' : 'active';
    if (status !== loan.status) {
      db.prepare('UPDATE loans SET status = ? WHERE id = ?').run(status, id);
      loan = loanWithCalc(db.prepare('SELECT * FROM loans WHERE id = ?').get(id));
    }
  }
  const lent = loan.direction !== 'borrowed';
  for (const r of loan.repayments) {
    const entry = db.prepare('SELECT id FROM transactions WHERE repayment_id = ?').get(r.id);
    if (!r.track_interest || r.interest <= 0) {
      if (entry) db.prepare('DELETE FROM transactions WHERE id = ?').run(entry.id);
    } else if (entry) {
      db.prepare('UPDATE transactions SET amount = ?, txn_date = ? WHERE id = ?').run(r.interest, r.repay_date, entry.id);
    } else {
      db.prepare('INSERT INTO transactions (user_id, type, category, amount, txn_date, note, repayment_id) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(loan.user_id, lent ? 'income' : 'expense', lent ? 'Interest Received' : 'Interest Paid', r.interest, r.repay_date,
          `Loan interest, ${loan.borrower}`, r.id);
      plans.count(loan.user_id);
    }
  }
  return loan;
}

// Validates a new or edited loan. Missing fields fall back to the existing loan.
function readLoan(body, old = {}) {
  const pick = (key, fallback) => (body[key] !== undefined ? body[key] : old[key] !== undefined ? old[key] : fallback);
  const l = {
    borrower: String(pick('borrower', '') || '').trim(),
    principal: Number(pick('principal', 0)),
    annual_rate: Number(pick('annual_rate', 0) || 0),
    start_date: pick('start_date'),
    notes: String(pick('notes', '') || ''),
    direction: pick('direction', 'lent'),
    due_date: pick('due_date', null) || null,
    installments: Number(pick('installments', 1) || 1),
    phone: String(pick('phone', '') || '').replace(/[^\d+]/g, '').slice(0, 20)
  };
  if (!l.borrower || !(l.principal > 0) || !Number.isFinite(l.principal)) return { error: 'borrower and positive principal required' };
  if (!(l.annual_rate >= 0) || !Number.isFinite(l.annual_rate)) return { error: 'Interest rate must be 0 or more' };
  if (!isDate(l.start_date)) return { error: 'start_date required' };
  if (!['lent', 'borrowed'].includes(l.direction)) return { error: 'Invalid direction' };
  if (l.due_date && (!isDate(l.due_date) || l.due_date < l.start_date)) return { error: 'The due date must be on or after the loan date' };
  if (!Number.isInteger(l.installments) || l.installments < 1 || l.installments > 600) return { error: 'Number of payments must be between 1 and 600' };
  if (l.installments > 1 && !l.due_date) return { error: 'Set the first due date for a loan paid in instalments' };
  return { loan: l };
}

function register(app, requireAuth) {
  app.get('/api/loans', requireAuth, (req, res) => res.json(loansOf(req.user.id)));

  app.get('/api/loans/summary', requireAuth, (req, res) => {
    const active = loansOf(req.user.id).filter((l) => l.status === 'active');
    const total = (rows, key) => Math.round(rows.reduce((s, l) => s + l.calc[key], 0) * 100) / 100;
    const lent = active.filter((l) => l.direction !== 'borrowed');
    const borrowed = active.filter((l) => l.direction === 'borrowed');
    res.json({
      activeLoans: lent.length,
      totalOutstanding: total(lent, 'totalOutstanding'),
      totalPrincipal: total(lent, 'outstandingPrincipal'),
      totalInterest: total(lent, 'accruedInterest'),
      borrowedLoans: borrowed.length,
      totalBorrowed: total(borrowed, 'totalOutstanding')
    });
  });

  app.get('/api/loans/:id', requireAuth, (req, res) => {
    const loan = getOwnLoan(req.params.id, req.user.id);
    if (!loan) return res.status(404).json({ error: 'Not found' });
    res.json(loanWithCalc(loan));
  });

  app.post('/api/loans', requireAuth, (req, res) => {
    const { loan, error } = readLoan(req.body || {});
    if (error) return res.status(400).json({ error });
    const info = db.prepare(`INSERT INTO loans (user_id, borrower, principal, annual_rate, start_date, notes, direction, due_date, installments, phone)
      VALUES (@user_id, @borrower, @principal, @annual_rate, @start_date, @notes, @direction, @due_date, @installments, @phone)`).run({ ...loan, user_id: req.user.id });
    res.json(loanWithCalc(db.prepare('SELECT * FROM loans WHERE id = ?').get(info.lastInsertRowid)));
  });

  app.put('/api/loans/:id', requireAuth, (req, res) => {
    const existing = getOwnLoan(req.params.id, req.user.id);
    if (!existing) return res.status(404).json({ error: 'Not found' });
    const { status } = req.body || {};
    if (status !== undefined && !['active', 'closed'].includes(status)) return res.status(400).json({ error: 'Invalid status' });
    const { loan, error } = readLoan(req.body || {}, existing);
    if (error) return res.status(400).json({ error });
    if (loan.direction !== existing.direction) return res.status(400).json({ error: 'A loan cannot switch between lent and borrowed' });
    const first = db.prepare('SELECT MIN(repay_date) AS d FROM loan_repayments WHERE loan_id = ?').get(existing.id).d;
    if (first && loan.start_date > first) return res.status(400).json({ error: 'The loan date cannot be after its first payment' });
    res.json(db.transaction(() => {
      db.prepare(`UPDATE loans SET borrower=@borrower, principal=@principal, annual_rate=@annual_rate, start_date=@start_date, notes=@notes,
        due_date=@due_date, installments=@installments, phone=@phone, status=@status WHERE id=@id`)
        .run({ ...loan, direction: undefined, status: status || existing.status, id: existing.id });
      return refreshLoan(existing.id, !!status);
    })());
  });

  app.delete('/api/loans/:id', requireAuth, (req, res) => {
    db.prepare('DELETE FROM loans WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
    res.json({ ok: true });
  });

  app.post('/api/loans/:id/repayments', requireAuth, (req, res) => {
    const loan = getOwnLoan(req.params.id, req.user.id);
    if (!loan) return res.status(404).json({ error: 'Loan not found' });
    const { amount, repay_date, note, track_interest } = req.body || {};
    const amt = Number(amount);
    if (!(amt > 0) || !Number.isFinite(amt)) return res.status(400).json({ error: 'positive amount required' });
    if (!isDate(repay_date)) return res.status(400).json({ error: 'repay_date required' });
    if (repay_date < loan.start_date) return res.status(400).json({ error: 'The payment cannot be before the loan date' });
    res.json(db.transaction(() => {
      db.prepare('INSERT INTO loan_repayments (loan_id, amount, repay_date, note, track_interest) VALUES (?, ?, ?, ?, ?)')
        .run(loan.id, amt, repay_date, String(note || ''), track_interest ? 1 : 0);
      return refreshLoan(loan.id);
    })());
  });

  app.delete('/api/loans/:loanId/repayments/:repaymentId', requireAuth, (req, res) => {
    const loan = getOwnLoan(req.params.loanId, req.user.id);
    if (!loan) return res.status(404).json({ error: 'Loan not found' });
    db.transaction(() => {
      const own = db.prepare('SELECT id FROM loan_repayments WHERE id = ? AND loan_id = ?').get(req.params.repaymentId, loan.id);
      if (!own) return;
      db.prepare('DELETE FROM transactions WHERE repayment_id = ?').run(own.id);
      db.prepare('DELETE FROM loan_repayments WHERE id = ?').run(own.id);
      refreshLoan(loan.id);
    })();
    res.json({ ok: true });
  });
}

module.exports = { register, loansOf, refreshLoan };
