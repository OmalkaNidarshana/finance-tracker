// Subscription plans and how many records (entries) each person may add a month.
const db = require('../db');
const { today, addMonths } = require('./dates');

// price: USD a month. limit: records a month, null = no limit.
const PLANS = [
  { id: 'free', name: 'Free', price: 0, limit: 20 },
  { id: 'starter', name: 'Starter', price: 5, limit: 200 },
  { id: 'plus', name: 'Plus', price: 15, limit: 500 },
  { id: 'unlimited', name: 'Unlimited', price: 25, limit: null }
];
const byId = (id) => PLANS.find((p) => p.id === id);

// The month being counted: from the 1st on Free, from the day the plan began on a paid plan.
function period(planId, since, now) {
  const anchor = planId === 'free' || !since || since > now ? `${now.slice(0, 7)}-01` : since;
  let n = 0;
  while (addMonths(anchor, n + 1) <= now) n++;
  return { start: addMonths(anchor, n), resets: addMonths(anchor, n + 1) };
}

const getUser = db.prepare('SELECT is_admin, plan, plan_since, plan_until FROM users WHERE id = ?');
const getUsed = db.prepare('SELECT used FROM usage WHERE user_id = ? AND period_start = ?');
const addUsed = db.prepare(`INSERT INTO usage (user_id, period_start, used) VALUES (?, ?, ?)
  ON CONFLICT (user_id, period_start) DO UPDATE SET used = used + excluded.used`);

// The plan in force today. An ended plan falls back to Free; the admin is never limited.
function planOf(userId, now = today()) {
  const u = getUser.get(userId);
  const ended = !!u.plan_until && u.plan_until < now;
  const plan = u.is_admin ? byId('unlimited') : (!ended && byId(u.plan)) || byId('free');
  const { start, resets } = period(plan.id, u.plan_since, now);
  const row = getUsed.get(userId, start);
  const used = row ? row.used : 0;
  return { ...plan, used, left: plan.limit === null ? null : Math.max(0, plan.limit - used), start, resets, until: ended || u.is_admin ? null : u.plan_until };
}

// Call next to every new entry. Deleting an entry does not give the record back.
function count(userId, n = 1, now = today()) {
  addUsed.run(userId, planOf(userId, now).start, n);
}

class LimitError extends Error {
  constructor(plan, wanted) {
    super(plan.left && wanted > 1
      ? `This adds ${wanted} records, but you have ${plan.left} left until ${plan.resets}. See Plan and usage on the Account page to upgrade.`
      : `You have used all ${plan.limit} records of your ${plan.name} plan until ${plan.resets}. See Plan and usage on the Account page to upgrade.`);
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

module.exports = { PLANS, byId, period, planOf, count, withinLimit, setPlan };
