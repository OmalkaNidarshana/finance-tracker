const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const Database = require('better-sqlite3');
const { start, tempDir } = require('./helper');
const { today, addDays } = require('../lib/dates');

test('deleting a person removes all their data and nobody else\'s', async (t) => {
  const dir = tempDir();
  const s = await start(3469, dir);
  t.after(s.stop);
  const admin = await s.login('admin', 'admin-pass');
  const db = new Database(path.join(dir, 'ledger.db'));
  t.after(() => db.close());

  // The same full set of records for the admin and for sara
  const fill = async (call, note) => {
    const post = async (u, b) => { const r = await call('POST', u, b); assert.equal(r.status, 200, `${u} ${JSON.stringify(r.data)}`); return r.data; };
    const a = (await post('/api/accounts', { name: 'A', kind: 'bank' })).id, b = (await post('/api/accounts', { name: 'B', kind: 'cash' })).id;
    const e = await post('/api/transactions', { type: 'expense', category: 'Health', amount: 5, txn_date: today(), note, account_id: a });
    assert.equal((await call('PUT', `/api/transactions/${e.id}/receipt`, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1]), 'image/jpeg')).status, 200);
    await post('/api/transfers', { from_account: a, to_account: b, amount: 1, transfer_date: today() });
    await post('/api/categories', { name: 'Pets', type: 'expense' });
    await post('/api/budgets', { category: 'Pets', amount: 10 });
    await post('/api/recurring', { type: 'expense', category: 'Pets', amount: 1, frequency: 'monthly', start_date: addDays(today(), 5), account_id: b });
    const g = (await post('/api/goals', { name: 'G', target_amount: 10 })).id;
    await post(`/api/goals/${g}/payments`, { amount: 1 });
    const l = (await post('/api/loans', { borrower: note, principal: 36500, annual_rate: 10, start_date: '2026-01-01' })).id;
    await post(`/api/loans/${l}/repayments`, { amount: 5000, repay_date: '2026-04-11', track_interest: true });
    await post('/api/push/subscribe', { subscription: { endpoint: `https://fcm.googleapis.com/${note}`, keys: { p256dh: 'a', auth: 'b' } } });
  };
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all().map((x) => x.name);
  const counts = () => Object.fromEntries(tables.map((x) => [x, db.prepare(`SELECT COUNT(*) AS c FROM ${x}`).get().c]));
  await fill(admin, 'admin-note');
  const before = counts();

  const { id, tempPassword } = (await admin('POST', '/api/admin/users', { email: 'sara@example.com' })).data;
  const sara = await s.login('sara', tempPassword);
  await sara('POST', '/api/me/password', { current: tempPassword, next: 'sara-pass-1' });
  await fill(sara, 'very-private-note');
  db.prepare("INSERT INTO password_resets (user_id, token_hash, expires) VALUES (?, 'x', 1)").run(id);
  // Every table that belongs to a person is covered, so a new one cannot be forgotten
  for (const x of tables.filter((n) => db.prepare(`PRAGMA table_info(${n})`).all().some((c) => c.name === 'user_id'))) {
    assert.ok(db.prepare(`SELECT 1 FROM ${x} WHERE user_id = ?`).get(id), `no test data in ${x}`);
  }

  const del = (call, who, username) => call('DELETE', `/api/admin/users/${who}`, { username });
  const adminId = db.prepare('SELECT id FROM users WHERE is_admin = 1').get().id;
  assert.equal((await del(sara, id, 'sara')).status, 403);
  assert.equal((await del(admin, id, 'sar')).status, 400);
  assert.equal((await del(admin, adminId, 'admin')).status, 400);
  assert.equal((await del(admin, 999, 'x')).status, 404);
  assert.equal((await del(admin, id, 'sara')).status, 200);

  assert.deepEqual(counts(), before);
  assert.deepEqual(db.pragma('foreign_key_check'), []);
  assert.equal((await sara('GET', '/api/transactions')).status, 401);
  for (const f of fs.readdirSync(dir)) assert.ok(!fs.readFileSync(path.join(dir, f)).includes('very-private-note'), f); // gone from the file itself
  assert.equal((await admin('POST', '/api/admin/users', { email: 'sara@example.com' })).status, 200); // the name is free again
});
