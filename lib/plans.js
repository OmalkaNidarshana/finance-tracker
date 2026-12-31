// Subscription plans and how many records (entries) each person may add in total.
const db = require('../db');
const { today } = require('./dates');

// price: USD a month. limit: records in total, null = no limit.
// The count never starts again: not each month, not on renewal, and not when the plan changes.
const PLANS = [
  { id: 'free', name: 'Free', price: 0, limit: 100 },
  { id: 'starter', name: 'Starter', price: 5, limit: 500 },
  { id: 'plus', name: 'Plus', price: 15, limit: 1000 },
  { id: 'unlimited', name: 'Unlimited', price: 25, limit: null }
];
const byId = (id) => PLANS.find((p) => p.id === id);

const getUser = db.prepare('SELECT is_admin, plan, plan_until FROM users WHERE id = ?');
const getUsed = db.prepare('SELECT COALESCE(SUM(used), 0) AS used FROM usage WHERE user_id = ?');
const addUsed = db.prepare(`INSERT INTO usage (user_id, period_start, used) VALUES (?, ?, ?)
  ON CONFLICT (user_id, period_start) DO UPDATE SET used = used + excluded.used`);

// The plan in force today. An ended plan falls back to Free; the admin is never limited.
function planOf(userId, now = today()) {
  const u = getUser.get(userId);
  const ended = !!u.plan_until && u.plan_until < now;
  const plan = u.is_admin ? byId('unlimited') : (!ended && byId(u.plan)) || byId('free');
  const { used } = getUsed.get(userId);
  return { ...plan, used, left: plan.limit === null ? null : Math.max(0, plan.limit - used), until: ended || u.is_admin ? null : u.plan_until };
}

// Call next to every new entry. Deleting an entry does not give the record back.
function count(userId, n = 1, now = today()) {
  addUsed.run(userId, `${now.slice(0, 7)}-01`, n); // stored by month, limited by the total
}

class LimitError extends Error {
  constructor(plan, wanted) {
    super(plan.left && wanted > 1
      ? `This adds ${wanted} records, but you have ${plan.left} left on your ${plan.name} plan. See Plan and usage on the Account page to upgrade.`
      : `You have used all ${plan.limit} records of your ${plan.name} plan. See Plan and usage on the Account page to upgrade.`);
    this.status = 402;
  }
}

// Runs work that adds entries, and undoes all of it if it goes past the limit.
// Recurring and loan interest entries that fall due by themselves are counted but never refused.
function withinLimit(userId, work) {
  return db.transaction(() => {
    const before = planOf(userId);
    const result = work();
    const after = planOf(userId);
    if (after.limit !== null && after.used > after.limit && after.used > before.used) throw new LimitError(before, after.used - before.used);
    return result;
  })();
}

// until: last day of the plan, or null for no end
function setPlan(userId, planId, until = null, now = today()) {
  db.prepare('UPDATE users SET plan_since = CASE WHEN plan = @plan AND (plan_until IS NULL OR plan_until >= @now) THEN COALESCE(plan_since, @now) ELSE @now END, plan = @plan, plan_until = @until WHERE id = @id')
    .run({ id: userId, plan: planId, until, now });
}

module.exports = { PLANS, byId, planOf, count, withinLimit, setPlan };
