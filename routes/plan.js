// Accounts and transfers, budgets, recurring entries, savings goals, overview alerts and notifications.
const db = require('../db');
const { today, isDate, isMonth, addDays } = require('../lib/dates');
const { runRecurring, nextOnOrAfter } = require('../lib/recurring');
const { round2 } = require('../lib/schedule');
const { loansOf } = require('./loans');
const push = require('../lib/push');
const plans = require('../lib/plans');

const bad = (res, error) => res.status(400).json({ error });
const missing = (res) => res.status(404).json({ error: 'Not found' });
const money = (v) => { const n = Number(v); return Number.isFinite(n) && v !== '' && v !== null ? round2(n) : NaN; };
const text = (v, max = 200) => String(v ?? '').trim().slice(0, max);
const own = (table, id, uid) => db.prepare(`SELECT * FROM ${table} WHERE id = ? AND user_id = ?`).get(id, uid);

// null = no account; undefined = not a valid account of this user
function accountId(value, uid) {
  if (value === undefined || value === null || value === '') return null;
  const a = own('accounts', value, uid);
  return a ? a.id : undefined;
}

function budgetsOf(uid, month) {
  return db.prepare(`SELECT b.id, b.category, b.amount, COALESCE((SELECT SUM(t.amount) FROM transactions t
      WHERE t.user_id = b.user_id AND t.type = 'expense' AND t.category = b.category AND t.txn_date LIKE ?), 0) AS spent
    FROM budgets b WHERE b.user_id = ? ORDER BY b.category`).all(`${month}%`, uid);
}

function register(app, requireAuth) {
  // ---------- Accounts ----------
  app.get('/api/accounts', requireAuth, (req, res) => {
    res.json(db.prepare(`SELECT a.id, a.name, a.kind, a.opening_balance, ROUND(a.opening_balance
        + COALESCE((SELECT SUM(CASE type WHEN 'income' THEN amount ELSE -amount END) FROM transactions WHERE account_id = a.id), 0)
        + COALESCE((SELECT SUM(amount) FROM transfers WHERE to_account = a.id), 0)
        - COALESCE((SELECT SUM(amount) FROM transfers WHERE from_account = a.id), 0), 2) AS balance
      FROM accounts a WHERE a.user_id = ? AND a.archived = 0 ORDER BY a.id`).all(req.user.id));
  });
  const readAccount = (b) => {
    const a = { name: text(b.name, 60), kind: b.kind, opening: money(b.opening_balance ?? 0) };
    if (!a.name) return { error: 'Give the account a name' };
    if (!['cash', 'bank', 'card'].includes(a.kind)) return { error: 'Choose cash, bank or card' };
    if (Number.isNaN(a.opening)) return { error: 'Enter a valid starting balance' };
    return { a };
  };
  app.post('/api/accounts', requireAuth, (req, res) => {
    const { a, error } = readAccount(req.body || {});
    if (error) return bad(res, error);
    const info = db.prepare('INSERT INTO accounts (user_id, name, kind, opening_balance) VALUES (?, ?, ?, ?)').run(req.user.id, a.name, a.kind, a.opening);
    res.json({ id: info.lastInsertRowid });
  });
  app.put('/api/accounts/:id', requireAuth, (req, res) => {
    if (!own('accounts', req.params.id, req.user.id)) return missing(res);
    const { a, error } = readAccount(req.body || {});
    if (error) return bad(res, error);
    db.prepare('UPDATE accounts SET name = ?, kind = ?, opening_balance = ? WHERE id = ?').run(a.name, a.kind, a.opening, req.params.id);
    res.json({ ok: true });
  });
  // An account that has been used is closed (hidden), so past entries keep pointing at it.
  app.delete('/api/accounts/:id', requireAuth, (req, res) => {
    const a = own('accounts', req.params.id, req.user.id);
    if (!a) return missing(res);
    const used = db.prepare(`SELECT 1 FROM transactions WHERE account_id = @id UNION ALL SELECT 1 FROM transfers WHERE from_account = @id OR to_account = @id LIMIT 1`).get({ id: a.id });
    db.transaction(() => {
      db.prepare('UPDATE recurring SET account_id = NULL WHERE account_id = ?').run(a.id);
      db.prepare(used ? 'UPDATE accounts SET archived = 1 WHERE id = ?' : 'DELETE FROM accounts WHERE id = ?').run(a.id);
    })();
    res.json({ ok: true, closed: !!used });
  });

  app.get('/api/transfers', requireAuth, (req, res) => {
    res.json(db.prepare(`SELECT t.*, f.name AS from_name, o.name AS to_name FROM transfers t
      JOIN accounts f ON f.id = t.from_account JOIN accounts o ON o.id = t.to_account
      WHERE t.user_id = ? ORDER BY t.transfer_date DESC, t.id DESC LIMIT 50`).all(req.user.id));
  });
  app.post('/api/transfers', requireAuth, (req, res) => {
    const b = req.body || {};
    const from = accountId(b.from_account, req.user.id), to = accountId(b.to_account, req.user.id), amount = money(b.amount);
    if (!from || !to) return bad(res, 'Choose both accounts');
    if (from === to) return bad(res, 'Choose two different accounts');
    if (!(amount > 0)) return bad(res, 'Enter an amount above zero');
    if (!isDate(b.transfer_date)) return bad(res, 'Enter a date');
    const info = db.prepare('INSERT INTO transfers (user_id, from_account, to_account, amount, transfer_date, note) VALUES (?, ?, ?, ?, ?, ?)')
      .run(req.user.id, from, to, amount, b.transfer_date, text(b.note));
    res.json({ id: info.lastInsertRowid });
  });
  app.delete('/api/transfers/:id', requireAuth, (req, res) => {
    db.prepare('DELETE FROM transfers WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
    res.json({ ok: true });
  });

  // ---------- Budgets (one monthly amount per expense category) ----------
  app.get('/api/budgets', requireAuth, (req, res) => {
    res.json(budgetsOf(req.user.id, isMonth(req.query.month) ? req.query.month : today().slice(0, 7)));
  });
  app.post('/api/budgets', requireAuth, (req, res) => {
    const category = text((req.body || {}).category, 60), amount = money((req.body || {}).amount);
    if (!category) return bad(res, 'Choose a category');
    if (!(amount > 0)) return bad(res, 'Enter an amount above zero');
    db.prepare('INSERT INTO budgets (user_id, category, amount) VALUES (?, ?, ?) ON CONFLICT (user_id, category) DO UPDATE SET amount = excluded.amount')
      .run(req.user.id, category, amount);
    res.json({ ok: true });
  });
  app.delete('/api/budgets/:id', requireAuth, (req, res) => {
    db.prepare('DELETE FROM budgets WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
    res.json({ ok: true });
  });

  // ---------- Recurring entries ----------
  app.get('/api/recurring', requireAuth, (req, res) => {
    res.json(db.prepare('SELECT * FROM recurring WHERE user_id = ? ORDER BY active DESC, next_date').all(req.user.id));
  });
  const readRule = (b, uid) => {
    const r = {
      type: b.type, category: text(b.category, 60), amount: money(b.amount), note: text(b.note),
      frequency: b.frequency, start_date: b.start_date, active: b.active === false || b.active === 0 ? 0 : 1, account_id: accountId(b.account_id, uid)
    };
    if (!['income', 'expense'].includes(r.type) || !r.category) return { error: 'Choose a type and category' };
    if (!(r.amount > 0)) return { error: 'Enter an amount above zero' };
    if (!['weekly', 'monthly', 'yearly'].includes(r.frequency)) return { error: 'Choose how often it repeats' };
    if (!isDate(r.start_date)) return { error: 'Enter a date' };
    if (r.start_date < addDays(today(), -366)) return { error: 'The first date can be at most a year ago' };
    if (r.account_id === undefined) return { error: 'Choose one of your accounts' };
    return { r };
  };
  app.post('/api/recurring', requireAuth, (req, res) => {
    const { r, error } = readRule(req.body || {}, req.user.id);
    if (error) return bad(res, error);
    runRecurring(req.user.id); // other entries already due are not part of this request
    res.json(plans.withinLimit(req.user.id, () => { // a past first date adds entries at once, so the limit applies
      const info = db.prepare(`INSERT INTO recurring (user_id, type, category, amount, note, frequency, start_date, next_date, active, account_id)
        VALUES (@user_id, @type, @category, @amount, @note, @frequency, @start_date, @start_date, @active, @account_id)`).run({ ...r, user_id: req.user.id });
      return { id: info.lastInsertRowid, added: runRecurring(req.user.id) };
    }));
  });
  // Edits only affect future entries, so nothing already added is repeated.
  app.put('/api/recurring/:id', requireAuth, (req, res) => {
    runRecurring(req.user.id);
    const old = own('recurring', req.params.id, req.user.id);
    if (!old) return missing(res);
    const b = req.body || {};
    const sameDates = b.start_date === old.start_date && b.frequency === old.frequency;
    const { r, error } = readRule(sameDates ? { ...b, start_date: today() } : b, req.user.id);
    if (error) return bad(res, error);
    if (sameDates) r.start_date = old.start_date;
    let from = sameDates ? old.next_date : addDays(today(), 1);
    if (!sameDates && r.start_date >= today()) from = r.start_date;
    if (!old.active && r.active && from < today()) from = today(); // skip dates missed while paused
    res.json(plans.withinLimit(req.user.id, () => {
      db.prepare(`UPDATE recurring SET type=@type, category=@category, amount=@amount, note=@note, frequency=@frequency,
        start_date=@start_date, next_date=@next_date, active=@active, account_id=@account_id WHERE id=@id`).run({ ...r, next_date: nextOnOrAfter(r, from), id: old.id });
      return { ok: true, added: runRecurring(req.user.id) };
    }));
  });
  app.delete('/api/recurring/:id', requireAuth, (req, res) => {
    db.prepare('DELETE FROM recurring WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
    res.json({ ok: true });
  });

  // ---------- Savings goals ----------
  app.get('/api/goals', requireAuth, (req, res) => {
    res.json(db.prepare(`SELECT g.*, ROUND(COALESCE((SELECT SUM(amount) FROM goal_payments WHERE goal_id = g.id), 0), 2) AS saved
      FROM goals g WHERE g.user_id = ? ORDER BY g.target_date IS NULL, g.target_date, g.id`).all(req.user.id));
  });
  const readGoal = (b) => {
    const g = { name: text(b.name, 80), target: money(b.target_amount), date: b.target_date || null };
    if (!g.name) return { error: 'Give the goal a name' };
    if (!(g.target > 0)) return { error: 'Enter a target above zero' };
    if (g.date && !isDate(g.date)) return { error: 'Enter a valid date' };
    return { g };
  };
  app.post('/api/goals', requireAuth, (req, res) => {
    const { g, error } = readGoal(req.body || {});
    if (error) return bad(res, error);
    const info = db.prepare('INSERT INTO goals (user_id, name, target_amount, target_date) VALUES (?, ?, ?, ?)').run(req.user.id, g.name, g.target, g.date);
    res.json({ id: info.lastInsertRowid });
  });
  app.put('/api/goals/:id', requireAuth, (req, res) => {
    if (!own('goals', req.params.id, req.user.id)) return missing(res);
    const { g, error } = readGoal(req.body || {});
    if (error) return bad(res, error);
    db.prepare('UPDATE goals SET name = ?, target_amount = ?, target_date = ? WHERE id = ?').run(g.name, g.target, g.date, req.params.id);
    res.json({ ok: true });
  });
  app.delete('/api/goals/:id', requireAuth, (req, res) => {
    db.prepare('DELETE FROM goals WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
    res.json({ ok: true });
  });
  // Positive adds to the goal, negative takes money back out
  app.post('/api/goals/:id/payments', requireAuth, (req, res) => {
    const goal = own('goals', req.params.id, req.user.id);
    if (!goal) return missing(res);
    const amount = money((req.body || {}).amount);
    if (!amount) return bad(res, 'Enter an amount');
    const saved = db.prepare('SELECT COALESCE(SUM(amount), 0) AS s FROM goal_payments WHERE goal_id = ?').get(goal.id).s;
    if (round2(saved + amount) < 0) return bad(res, 'That is more than you have saved');
    db.prepare('INSERT INTO goal_payments (goal_id, amount, paid_date) VALUES (?, ?, ?)').run(goal.id, amount, today());
    res.json({ ok: true });
  });

  // ---------- Things that need attention, for the overview ----------
  app.get('/api/alerts', requireAuth, (req, res) => {
    const soon = addDays(today(), 7);
    const loans = loansOf(req.user.id).filter((l) => l.status === 'active' && l.schedule && l.schedule.next && l.schedule.next.date <= soon)
      .map((l) => ({
        kind: 'loan', name: l.borrower, direction: l.direction, late: !!l.schedule.overdueSince,
        date: l.schedule.overdueSince || l.schedule.next.date, amount: l.schedule.overdueAmount || l.schedule.next.remaining
      })).sort((a, b) => (a.date < b.date ? -1 : 1));
    const budgets = budgetsOf(req.user.id, today().slice(0, 7)).filter((b) => b.spent >= b.amount * 0.8)
      .map((b) => ({ kind: 'budget', name: b.category, spent: b.spent, amount: b.amount }));
    const p = plans.planOf(req.user.id);
    const usage = p.limit !== null && p.used >= p.limit * 0.8 ? [{ kind: 'plan', name: p.name, used: p.used, limit: p.limit }] : [];
    const waiting = req.user.is_admin ? db.prepare("SELECT COUNT(*) AS n FROM access_requests WHERE status = 'new'").get().n : 0;
    res.json([...(waiting ? [{ kind: 'request', count: waiting }] : []), ...usage, ...loans, ...budgets]);
  });

  // ---------- Notifications ----------
  app.get('/api/push/key', requireAuth, (req, res) => res.json({ key: push.publicKey }));
  app.post('/api/push/subscribe', requireAuth, (req, res) => {
    const s = (req.body || {}).subscription;
    if (!push.validSubscription(s)) return bad(res, 'This browser cannot receive notifications');
    db.prepare(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)
      ON CONFLICT (endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth`)
      .run(req.user.id, s.endpoint, s.keys.p256dh, s.keys.auth);
    res.json({ ok: true });
  });
  app.post('/api/push/unsubscribe', requireAuth, (req, res) => {
    db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?').run(String((req.body || {}).endpoint || ''), req.user.id);
    res.json({ ok: true });
  });
  app.post('/api/push/test', requireAuth, async (req, res) => {
    const sent = await push.sendToUser(req.user.id, { title: 'Anovex Finance', body: 'Reminders are working on this device.', view: 'loans' });
    if (!sent) return bad(res, 'The notification could not be sent');
    res.json({ ok: true });
  });
}

module.exports = { register, accountId };
