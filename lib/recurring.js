// Turns recurring rules (salary, rent, bills) into real entries once their date arrives.
const db = require('../db');
const { today, addDays, addMonths } = require('./dates');
const plans = require('./plans');

function nthDate(rule, n) {
  if (rule.frequency === 'weekly') return addDays(rule.start_date, 7 * n);
  return addMonths(rule.start_date, (rule.frequency === 'yearly' ? 12 : 1) * n);
}

// First date in the rule's sequence that is on or after `from`
function nextOnOrAfter(rule, from) {
  let n = 0;
  while (nthDate(rule, n) < from) n++;
  return nthDate(rule, n);
}

const insert = db.prepare('INSERT INTO transactions (user_id, type, category, amount, txn_date, note, account_id) VALUES (?, ?, ?, ?, ?, ?, ?)');
const advance = db.prepare('UPDATE recurring SET next_date = ? WHERE id = ?');

// Safe to call often: each date is added and the rule moved on in one database transaction.
const runRecurring = db.transaction((userId) => {
  const now = today();
  const rules = userId
    ? db.prepare('SELECT * FROM recurring WHERE active = 1 AND next_date <= ? AND user_id = ?').all(now, userId)
    : db.prepare('SELECT r.* FROM recurring r JOIN users u ON u.id = r.user_id WHERE r.active = 1 AND r.next_date <= ? AND u.disabled = 0').all(now);
  let added = 0;
  for (const rule of rules) {
    let date = rule.next_date;
    while (date <= now) {
      insert.run(rule.user_id, rule.type, rule.category, rule.amount, date, rule.note, rule.account_id);
      plans.count(rule.user_id);
      added++;
      date = nextOnOrAfter(rule, addDays(date, 1));
    }
    advance.run(date, rule.id);
  }
  return added;
});

module.exports = { runRecurring, nextOnOrAfter };
