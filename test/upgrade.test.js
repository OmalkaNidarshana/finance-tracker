// Opening a database from the version before budgets, accounts and due dates must keep every record.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const Database = require('better-sqlite3');
const { tempDir, start } = require('./helper');

test('upgrade from the previous database layout', async (t) => {
  const dir = tempDir();
  const old = new Database(path.join(dir, 'ledger.db'));
  old.exec(`
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE COLLATE NOCASE, password_hash TEXT NOT NULL, is_admin INTEGER NOT NULL DEFAULT 0,
      disabled INTEGER NOT NULL DEFAULT 0, must_change_password INTEGER NOT NULL DEFAULT 0, session_version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL DEFAULT (datetime('now')));
    CREATE TABLE categories (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, type TEXT NOT NULL, is_default INTEGER NOT NULL DEFAULT 0, user_id INTEGER REFERENCES users(id));
    CREATE TABLE transactions (id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, category TEXT NOT NULL, amount REAL NOT NULL, txn_date TEXT NOT NULL, note TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')), user_id INTEGER REFERENCES users(id));
    CREATE TABLE loans (id INTEGER PRIMARY KEY AUTOINCREMENT, borrower TEXT NOT NULL, principal REAL NOT NULL, annual_rate REAL NOT NULL DEFAULT 0, start_date TEXT NOT NULL, notes TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL DEFAULT (datetime('now')), user_id INTEGER REFERENCES users(id));
    CREATE TABLE loan_repayments (id INTEGER PRIMARY KEY AUTOINCREMENT, loan_id INTEGER NOT NULL REFERENCES loans(id) ON DELETE CASCADE, amount REAL NOT NULL, repay_date TEXT NOT NULL, note TEXT DEFAULT '', created_at TEXT NOT NULL DEFAULT (datetime('now')));
  `);
  old.prepare("INSERT INTO users (username, password_hash, is_admin) VALUES ('admin', ?, 1), ('old', 'x', 0)").run(require('bcryptjs').hashSync('admin-pass', 4));
  old.exec(`INSERT INTO transactions (type, category, amount, txn_date, user_id) VALUES ('income', 'Salary', 100, '2026-01-05', 1);
    INSERT INTO loans (borrower, principal, annual_rate, start_date, user_id) VALUES ('Old', 1000, 10, '2026-01-01', 1);
    INSERT INTO loan_repayments (loan_id, amount, repay_date) VALUES (1, 300, '2026-03-01');`);
  old.close();

  const s = await start(3463, dir);
  t.after(s.stop);
  const call = await s.login('admin', 'admin-pass');
  const [loan] = (await call('GET', '/api/loans')).data;
  assert.deepEqual([loan.borrower, loan.direction, loan.installments, loan.schedule, loan.repayments.length], ['Old', 'lent', 1, null, 1]);
  await call('PUT', `/api/loans/${loan.id}`, { notes: 'edited' });
  const entries = (await call('GET', '/api/transactions')).data;
  assert.equal(entries.length, 1); // old payments do not suddenly create income
  assert.equal(entries[0].account_id, null);
  // People from before subscriptions stay unlimited; new ones start on Free
  await call('POST', '/api/admin/users', { email: 'new@example.com' });
  assert.deepEqual((await call('GET', '/api/admin/users')).data.map((u) => u.plan.id), ['unlimited', 'unlimited', 'free']);
});
