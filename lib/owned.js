// Every table that holds a person's own rows, in an order that is safe to delete from.
// Receipts, loan payments and goal payments go with the rows they belong to.
// A new table with a user_id must be added here.
const db = require('../db');

const OWNED = ['transactions', 'transfers', 'recurring', 'accounts', 'loans', 'budgets', 'goals', 'categories', 'push_subscriptions', 'usage', 'password_resets'];
function deleteOwned(userId) {
  for (const table of OWNED) db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(userId);
}

module.exports = { deleteOwned };
