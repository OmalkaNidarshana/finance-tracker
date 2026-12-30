const test = require('node:test');
const assert = require('node:assert');
process.env.DATA_DIR = require('./helper').tempDir();
const db = require('../db');
const { period, planOf, count, setPlan } = require('../lib/plans');
test.after(() => db.close());

test('the month being counted', () => {
  assert.deepEqual(period('free', null, '2026-02-15'), { start: '2026-02-01', resets: '2026-03-01' });
  assert.deepEqual(period('plus', '2026-01-31', '2026-02-27'), { start: '2026-01-31', resets: '2026-02-28' });
  assert.deepEqual(period('plus', '2026-01-31', '2026-02-28'), { start: '2026-02-28', resets: '2026-03-31' });
  assert.deepEqual(period('plus', '2025-11-20', '2026-01-19'), { start: '2025-12-20', resets: '2026-01-20' });
});

test('usage starts again each month, and renewing keeps the billing day', () => {
  const id = db.prepare("INSERT INTO users (username, password_hash) VALUES ('a', 'x')").run().lastInsertRowid;
  count(id, 20, '2026-03-31');
  assert.equal(planOf(id, '2026-03-31').left, 0);
  assert.equal(planOf(id, '2026-04-01').left, 20);
  setPlan(id, 'starter', '2026-05-09', '2026-04-10');
  count(id, 5, '2026-04-12');
  setPlan(id, 'starter', '2026-06-09', '2026-05-05'); // paid a few days early
  assert.deepEqual([planOf(id, '2026-05-05').used, planOf(id, '2026-05-10').used], [5, 0]);
  assert.equal(planOf(id, '2026-06-09').id, 'starter');
  assert.equal(planOf(id, '2026-06-10').id, 'free');
});
