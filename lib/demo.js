// The public demo: one shared, read-only person with made-up records. Writing is refused in requireAuth (server.js).
const db = require('../db');
const { today, addDays, addMonths } = require('./dates');
const { deleteOwned } = require('./owned');
const { refreshLoan } = require('../routes/loans');

const USERNAME = 'demo guest'; // the space keeps it apart from every name a person can choose
const MONTHS = 24; // so that "this year" has a year before it to compare with

function demoId() {
  const u = db.prepare('SELECT id FROM users WHERE is_demo = 1').get();
  // '!' is not a password hash, so nobody can log in with a password
  return u ? u.id : db.prepare("INSERT INTO users (username, password_hash, is_demo, plan) VALUES (?, '!', 1, 'unlimited')").run(USERNAME).lastInsertRowid;
}

function fill(uid, now) {
  const insert = (table, row) => {
    const keys = Object.keys(row);
    return db.prepare(`INSERT INTO ${table} (${keys}) VALUES (${keys.map((k) => `@${k}`)})`).run(row).lastInsertRowid;
  };
  const mine = (table, row) => insert(table, { user_id: uid, ...row });
  const bank = mine('accounts', { name: 'Savings account', kind: 'bank', opening_balance: 180000 });
  const cash = mine('accounts', { name: 'Wallet', kind: 'cash', opening_balance: 15000 });
  const card = mine('accounts', { name: 'Credit card', kind: 'card', opening_balance: -12000 });
  mine('categories', { name: 'Gym', type: 'expense' });
  mine('categories', { name: 'Coffee', type: 'expense' });

  const thisMonth = `${now.slice(0, 7)}-01`;
  for (let back = MONTHS - 1; back >= 0; back--) {
    const first = addMonths(thisMonth, -back), n = MONTHS - back;
    const wave = (n * 7) % 5; // small, repeatable ups and downs
    const add = (day, type, category, amount, note, account_id) => {
      const txn_date = addDays(first, day - 1);
      if (txn_date <= now) mine('transactions', { type, category, amount, txn_date, note, account_id });
    };
    add(1, 'income', 'Salary', 165000 + (n > 12 ? 15000 : 0), 'Monthly salary', bank);
    add(1, 'expense', 'Rent/Mortgage', 48000, 'Apartment rent', bank);
    add(2, 'expense', 'Food & Groceries', 9200 + wave * 450, 'Supermarket', card);
    add(3, 'expense', 'Transport', 3400 + wave * 150, 'Fuel', card);
    add(4, 'expense', 'Coffee', 850, 'With friends', cash);
    add(5, 'expense', 'Utilities', 7600 + wave * 380, 'Electricity and water', bank);
    add(7, 'expense', 'Gym', 3500, 'Membership', card);
    add(9, 'expense', 'Food & Groceries', 8100 + wave * 300, 'Weekly shop', card);
    add(12, 'income', 'Business', 18000 + n * 900 + wave * 1500, 'Design work', bank);
    add(14, 'expense', 'Health', 2400 + wave * 600, 'Pharmacy', cash);
    add(16, 'expense', 'Entertainment', 2800 + wave * 350, 'Cinema', card);
    add(18, 'expense', 'Food & Groceries', 8700 + wave * 250, 'Market', cash);
    add(20, 'expense', 'Education', 9500, 'Online course', bank);
    add(23, 'expense', 'Shopping', 6400 + wave * 1700, 'Clothes and home', card);
    add(26, 'expense', 'Transport', 2900, 'Bus and taxi', cash);
    const topUp = addDays(first, 1), payCard = addDays(first, 24);
    if (topUp <= now) mine('transfers', { from_account: bank, to_account: cash, amount: 16800, transfer_date: topUp, note: 'Cash for the month' });
    if (payCard <= now) mine('transfers', { from_account: bank, to_account: card, amount: 39200, transfer_date: payCard, note: 'Card payment' });
  }

  for (const [category, amount] of [['Food & Groceries', 32000], ['Transport', 7000], ['Shopping', 12000], ['Entertainment', 5000]]) mine('budgets', { category, amount });
  const next = addMonths(thisMonth, 1);
  for (const [type, category, amount, note] of [['income', 'Salary', 180000, 'Monthly salary'], ['expense', 'Rent/Mortgage', 48000, 'Apartment rent']]) {
    mine('recurring', { type, category, amount, note, frequency: 'monthly', start_date: next, next_date: next, account_id: bank });
  }
  for (const [name, target_amount, months, saved] of [['Trip to Japan', 450000, 8, [60000, 60000, 75000]], ['Emergency fund', 300000, null, [100000, 80000, 60000]], ['New laptop', 220000, 4, [50000, 40000]]]) {
    const goal_id = mine('goals', { name, target_amount, target_date: months && addMonths(now, months) });
    saved.forEach((amount, i) => insert('goal_payments', { goal_id, amount, paid_date: addMonths(now, -i - 1) }));
  }

  const loan = (row, payments = []) => {
    const loan_id = mine('loans', row);
    payments.forEach(([months, amount]) => insert('loan_repayments', { loan_id, amount, repay_date: addMonths(row.start_date, months), track_interest: 1 }));
    refreshLoan(loan_id);
  };
  const ago = (months, days = 0) => addDays(addMonths(now, -months), days);
  loan({ borrower: 'Nimal Perera', principal: 120000, annual_rate: 12, start_date: ago(7), due_date: ago(5, -6), installments: 8, notes: 'For the shop' }, [2, 3, 4, 5, 6].map((m) => [m, 16000]));
  loan({ borrower: 'Ayesha Khan', principal: 45000, annual_rate: 0, start_date: ago(2), due_date: ago(-1), notes: 'Interest-free, one payment' });
  loan({ borrower: 'Ruwan Silva', principal: 30000, annual_rate: 10, start_date: ago(10) }, [[3, 15000], [6, 16500]]);
  loan({ borrower: 'City Bank', direction: 'borrowed', principal: 260000, annual_rate: 13, start_date: ago(6), due_date: ago(5), installments: 24 }, [[1, 14000], [2, 14000], [3, 14000], [4, 14000], [5, 14000], [6, 14000]]);
}

// Returns the demo person's id. The records are made again each day, so the dates always look current.
const open = db.transaction(() => {
  const uid = demoId(), now = today();
  const made = db.prepare("SELECT value FROM settings WHERE key = 'demo_date'").get();
  if (!made || made.value !== now) {
    deleteOwned(uid);
    fill(uid, now);
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('demo_date', ?)").run(now);
  }
  return uid;
});

// Reading is allowed everywhere except what belongs to the Account page
const HIDDEN = /^\/api\/(plan|push|admin|me\/)(\/|$)/i;
const allows = (req) => ['GET', 'HEAD'].includes(req.method) && !HIDDEN.test(req.path);

module.exports = { open, allows };
