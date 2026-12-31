const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'ledger.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// ---------- Base schema (original single-user layout; safe on old and new DBs) ----------
db.exec(`
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL CHECK (type IN ('income','expense')),
  is_default INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL CHECK (type IN ('income','expense')),
  category TEXT NOT NULL,
  amount REAL NOT NULL CHECK (amount > 0),
  txn_date TEXT NOT NULL,        -- YYYY-MM-DD
  note TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS loans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  borrower TEXT NOT NULL,
  principal REAL NOT NULL CHECK (principal > 0),
  annual_rate REAL NOT NULL DEFAULT 0,   -- simple interest, % per year
  start_date TEXT NOT NULL,              -- YYYY-MM-DD
  notes TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','closed')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS loan_repayments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  loan_id INTEGER NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
  amount REAL NOT NULL CHECK (amount > 0),
  repay_date TEXT NOT NULL,   -- YYYY-MM-DD
  note TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_repay_loan ON loan_repayments(loan_id);

-- ---------- Multi-user ----------
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  disabled INTEGER NOT NULL DEFAULT 0,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  session_version INTEGER NOT NULL DEFAULT 1,   -- bump to sign a user out everywhere
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

// ---------- Planning, receipts and notifications ----------
db.exec(`
CREATE TABLE IF NOT EXISTS accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('cash','bank','card')),
  opening_balance REAL NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS transfers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  from_account INTEGER NOT NULL REFERENCES accounts(id),
  to_account INTEGER NOT NULL REFERENCES accounts(id),
  amount REAL NOT NULL CHECK (amount > 0),
  transfer_date TEXT NOT NULL,
  note TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS budgets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  category TEXT NOT NULL,
  amount REAL NOT NULL CHECK (amount > 0),   -- per month
  UNIQUE (user_id, category)
);
CREATE TABLE IF NOT EXISTS recurring (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  type TEXT NOT NULL CHECK (type IN ('income','expense')),
  category TEXT NOT NULL,
  amount REAL NOT NULL CHECK (amount > 0),
  note TEXT DEFAULT '',
  frequency TEXT NOT NULL CHECK (frequency IN ('weekly','monthly','yearly')),
  start_date TEXT NOT NULL,
  next_date TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  account_id INTEGER REFERENCES accounts(id)
);
CREATE TABLE IF NOT EXISTS goals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  target_amount REAL NOT NULL CHECK (target_amount > 0),
  target_date TEXT
);
CREATE TABLE IF NOT EXISTS goal_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  goal_id INTEGER NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  amount REAL NOT NULL,                      -- negative = taken back out
  paid_date TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS receipts (
  txn_id INTEGER PRIMARY KEY REFERENCES transactions(id) ON DELETE CASCADE,
  image BLOB NOT NULL                        -- JPEG
);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL
);
`);

// ---------- Subscriptions, sign-up and password reset ----------
db.exec(`
CREATE TABLE IF NOT EXISTS usage (
  user_id INTEGER NOT NULL REFERENCES users(id),
  period_start TEXT NOT NULL,                -- first day of the month the records were added in
  used INTEGER NOT NULL DEFAULT 0,           -- records added, including ones deleted since
  PRIMARY KEY (user_id, period_start)
);
CREATE TABLE IF NOT EXISTS signups (         -- waiting for the email to be confirmed
  email TEXT PRIMARY KEY,
  username TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires INTEGER NOT NULL                   -- milliseconds
);
CREATE TABLE IF NOT EXISTS password_resets (
  user_id INTEGER PRIMARY KEY REFERENCES users(id),
  token_hash TEXT NOT NULL UNIQUE,
  expires INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS access_requests ( -- sent from the login page or the demo, answered by the admin
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  company TEXT NOT NULL DEFAULT '',
  job_title TEXT NOT NULL DEFAULT '',
  company_size TEXT NOT NULL DEFAULT '',
  plan TEXT NOT NULL,
  message TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','approved','declined')),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`);

// ---------- Migrations: add ownership (user_id) to existing tables ----------
function hasColumn(table, col) {
  return db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col);
}

const migrate = db.transaction(() => {
  if (!hasColumn('transactions', 'user_id')) {
    db.exec('ALTER TABLE transactions ADD COLUMN user_id INTEGER REFERENCES users(id)');
  }
  if (!hasColumn('loans', 'user_id')) {
    db.exec('ALTER TABLE loans ADD COLUMN user_id INTEGER REFERENCES users(id)');
  }
  if (!hasColumn('categories', 'user_id')) {
    // Old table had UNIQUE(name) which can't be altered in place, so rebuild it.
    // user_id NULL = shared default category; otherwise a personal category.
    db.exec(`
      CREATE TABLE categories_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        type TEXT NOT NULL CHECK (type IN ('income','expense')),
        is_default INTEGER NOT NULL DEFAULT 0,
        user_id INTEGER REFERENCES users(id)
      );
      INSERT INTO categories_new (id, name, type, is_default) SELECT id, name, type, is_default FROM categories;
      DROP TABLE categories;
      ALTER TABLE categories_new RENAME TO categories;
    `);
  }
  const add = (table, col, definition) => { if (!hasColumn(table, col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${definition}`); };
  add('transactions', 'account_id', 'INTEGER REFERENCES accounts(id)');
  add('transactions', 'repayment_id', 'INTEGER REFERENCES loan_repayments(id) ON DELETE SET NULL'); // set on interest entries made from a loan payment
  add('loan_repayments', 'track_interest', 'INTEGER NOT NULL DEFAULT 0');
  add('loans', 'direction', "TEXT NOT NULL DEFAULT 'lent'"); // or 'borrowed'
  add('loans', 'due_date', 'TEXT'); // first (or only) payment
  add('loans', 'installments', 'INTEGER NOT NULL DEFAULT 1'); // monthly payments
  add('loans', 'phone', "TEXT NOT NULL DEFAULT ''");
  add('users', 'last_reminder', 'TEXT');
  add('users', 'is_demo', 'INTEGER NOT NULL DEFAULT 0'); // the shared read-only demo, see lib/demo.js
  add('users', 'email', 'TEXT'); // lower case; empty for people the admin added
  add('users', 'plan_since', 'TEXT');
  add('users', 'plan_until', 'TEXT'); // last day, or empty for no end
  if (!hasColumn('users', 'plan')) {
    db.exec("ALTER TABLE users ADD COLUMN plan TEXT NOT NULL DEFAULT 'free'");
    db.exec("UPDATE users SET plan = 'unlimited'"); // people from before subscriptions keep everything, free of charge
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_cat_unique ON categories(COALESCE(user_id, 0), name);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email ON users(email);
    CREATE INDEX IF NOT EXISTS idx_txn_user_date ON transactions(user_id, txn_date);
    CREATE INDEX IF NOT EXISTS idx_txn_type ON transactions(type);
    CREATE INDEX IF NOT EXISTS idx_loans_user ON loans(user_id);
    CREATE INDEX IF NOT EXISTS idx_txn_account ON transactions(account_id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_txn_repayment ON transactions(repayment_id);
  `);
});
migrate();

// ---------- Shared default categories ----------
const seedCategories = [
  ['Salary', 'income'], ['Business', 'income'], ['Interest Received', 'income'], ['Other Income', 'income'],
  ['Food & Groceries', 'expense'], ['Rent/Mortgage', 'expense'], ['Utilities', 'expense'],
  ['Transport', 'expense'], ['Health', 'expense'], ['Entertainment', 'expense'],
  ['Education', 'expense'], ['Shopping', 'expense'], ['Interest Paid', 'expense'], ['Other Expense', 'expense']
];
const insertCat = db.prepare('INSERT OR IGNORE INTO categories (name, type, is_default, user_id) VALUES (?, ?, 1, NULL)');
db.transaction((rows) => { for (const [name, type] of rows) insertCat.run(name, type); })(seedCategories);

module.exports = db;
