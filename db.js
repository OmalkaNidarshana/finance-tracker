const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(path.join(DATA_DIR, 'ledger.db'));
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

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

CREATE INDEX IF NOT EXISTS idx_txn_date ON transactions(txn_date);
CREATE INDEX IF NOT EXISTS idx_txn_type ON transactions(type);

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
`);

// Seed default categories once
const seedCategories = [
  ['Salary', 'income'], ['Business', 'income'], ['Interest Received', 'income'], ['Other Income', 'income'],
  ['Food & Groceries', 'expense'], ['Rent/Mortgage', 'expense'], ['Utilities', 'expense'],
  ['Transport', 'expense'], ['Health', 'expense'], ['Entertainment', 'expense'],
  ['Education', 'expense'], ['Shopping', 'expense'], ['Other Expense', 'expense']
];
const insertCat = db.prepare('INSERT OR IGNORE INTO categories (name, type, is_default) VALUES (?, ?, 1)');
const seedTx = db.transaction((rows) => { for (const [name, type] of rows) insertCat.run(name, type); });
seedTx(seedCategories);

module.exports = db;
