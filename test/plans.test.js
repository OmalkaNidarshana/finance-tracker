const test = require('node:test');
const assert = require('node:assert');
process.env.DATA_DIR = require('./helper').tempDir();
const db = require('../db');
const { planOf, count, setPlan } = require('../lib/plans');
test.after(() => db.close());

test('the limit is a total: it never starts again, and carries over between plans', () => {
  const id = db.prepare("INSERT INTO users (username, password_hash) VALUES ('a', 'x')").run().lastInsertRowid;
  count(id, 100, '2026-03-31');
  assert.equal(planOf(id, '2026-04-01').left, 0); // a new month gives nothing back
  setPlan(id, 'starter', '2026-05-09', '2026-04-10');
  assert.equal(planOf(id, '2026-04-10').left, 400);
  count(id, 400, '2026-04-12');
  setPlan(id, 'starter', '2026-06-09', '2026-05-05'); // renewing gives nothing back either
  assert.deepEqual([planOf(id, '2026-05-10').used, planOf(id, '2026-05-10').left], [500, 0]);
  setPlan(id, 'plus', '2026-06-09', '2026-05-11');
  assert.equal(planOf(id, '2026-05-11').left, 500);
  assert.equal(planOf(id, '2026-06-09').id, 'plus');
  const ended = planOf(id, '2026-06-10');
  assert.deepEqual([ended.id, ended.used, ended.left], ['free', 500, 0]);
});
