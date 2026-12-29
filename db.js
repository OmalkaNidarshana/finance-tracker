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
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_cat_unique ON categories(COALESCE(user_id, 0), name);
    CREATE INDEX IF NOT EXISTS idx_txn_user_date ON transactions(user_id, txn_date);
    CREATE INDEX IF NOT EXISTS idx_txn_type ON transactions(type);
    CREATE INDEX IF NOT EXISTS idx_loans_user ON loans(user_id);
  `);
});
migrate();

// ---------- Shared default categories ----------
const seedCategories = [
  ['Salary', 'income'], ['Business', 'income'], ['Interest Received', 'income'], ['Other Income', 'income'],
  ['Food & Groceries', 'expense'], ['Rent/Mortgage', 'expense'], ['Utilities', 'expense'],
  ['Transport', 'expense'], ['Health', 'expense'], ['Entertainment', 'expense'],
  ['Education', 'expense'], ['Shopping', 'expense'], ['Other Expense', 'expense']
];
const insertCat = db.prepare('INSERT OR IGNORE INTO categories (name, type, is_default, user_id) VALUES (?, ?, 1, NULL)');
db.transaction((rows) => { for (const [name, type] of rows) insertCat.run(name, type); })(seedCategories);

module.exports = db;
