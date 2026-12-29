const test = require('node:test');
const assert = require('node:assert');
process.env.DATA_DIR = require('./helper').tempDir();
const db = require('../db');
const { reminderFor, sendReminders } = require('../lib/push');
const { today, addDays } = require('../lib/dates');

const loan = (days, extra = {}) => {
  const date = addDays(today(), days);
  return { status: 'active', direction: 'lent', borrower: 'Nimal', schedule: { next: { date, remaining: 500 }, overdueAmount: days < 0 ? 500 : 0, overdueSince: days < 0 ? date : null }, ...extra };
};
test.after(() => db.close());

test('which days get a reminder', () => {
  const said = [4, 3, 1, 0, -1, -2, -7, -8].map((d) => !!reminderFor(loan(d), today()));
  assert.deepEqual(said, [false, true, false, true, true, false, true, false]);
  assert.match(reminderFor(loan(0, { direction: 'borrowed' }), today()), /^You owe Nimal Rs 500\.00, due today$/);
  assert.equal(reminderFor(loan(0, { status: 'closed' }), today()), null);
});

test('one reminder a day, not before 8 am', async () => {
  db.exec("INSERT INTO users (username, password_hash) VALUES ('a', 'x'); INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (1, 'e', 'p', 'a')");
  const sent = [];
  const run = (hour) => sendReminders(() => [loan(0), loan(3)], async (id, m) => sent.push([id, m.body.split('\n').length]), hour);
  await run(7);
  assert.equal(sent.length, 0);
  await run(8); await run(9);
  assert.deepEqual(sent, [[1, 2]]);
});
