const test = require('node:test');
const assert = require('node:assert');
const { start } = require('./helper');
const { today, addDays, addMonths } = require('../lib/dates');

test('accounts, budgets, recurring, goals, import, reports, receipts, privacy', async (t) => {
  const s = await start(3462);
  t.after(s.stop);
  const call = await s.login('admin', 'admin-pass');
  const get = async (u) => (await call('GET', u)).data;
  const now = today(), month = now.slice(0, 7);

  // A second person, to check nothing leaks between users
  const { tempPassword } = (await call('POST', '/api/admin/users', { email: 'sara@example.com' })).data;
  const sara = await s.login('sara', tempPassword);
  await sara('POST', '/api/me/password', { current: tempPassword, next: 'sara-pass-1' });

  // Accounts and transfers
  const cash = (await call('POST', '/api/accounts', { name: 'Cash', kind: 'cash', opening_balance: 1000 })).data.id;
  const bank = (await call('POST', '/api/accounts', { name: 'Bank', kind: 'bank', opening_balance: 0 })).data.id;
  const spare = (await call('POST', '/api/accounts', { name: 'Spare', kind: 'card' })).data.id;
  const entry = (await call('POST', '/api/transactions', { type: 'expense', category: 'Transport', amount: 250.5, txn_date: now, note: 'Bus', account_id: cash })).data;
  await call('POST', '/api/transfers', { from_account: bank, to_account: cash, amount: 100, transfer_date: now });
  assert.deepEqual((await get('/api/accounts')).map((a) => a.balance), [849.5, -100, 0]);
  assert.equal((await call('POST', '/api/transfers', { from_account: bank, to_account: bank, amount: 1, transfer_date: now })).status, 400);
  assert.equal((await call('DELETE', `/api/accounts/${spare}`)).data.closed, false);
  assert.equal((await call('DELETE', `/api/accounts/${bank}`)).data.closed, true);
  assert.equal((await get('/api/accounts'))[0].balance, 849.5);
  assert.equal((await call('PUT', `/api/transactions/${entry.id}`, { amount: 300 })).data.account_id, cash); // older clients keep the account
  assert.equal((await sara('POST', '/api/transactions', { type: 'expense', category: 'x', amount: 1, txn_date: now, account_id: cash })).status, 400);

  // Budgets and alerts
  await call('POST', '/api/budgets', { category: 'Transport', amount: 1000 });
  assert.equal((await get('/api/alerts')).length, 0);
  await call('POST', '/api/budgets', { category: 'Transport', amount: 350 }); // replaces
  assert.deepEqual((await get('/api/budgets')).map((b) => [b.amount, b.spent]), [[350, 300]]);
  assert.equal((await get('/api/alerts'))[0].kind, 'budget');
  await call('POST', '/api/loans', { borrower: 'Late', principal: 500, annual_rate: 0, start_date: addDays(now, -40), due_date: addDays(now, -10) });
  await call('POST', '/api/loans', { borrower: 'Far', principal: 500, annual_rate: 0, start_date: now, due_date: addDays(now, 30) });
  const alerts = await get('/api/alerts');
  assert.deepEqual(alerts.map((a) => [a.kind, a.name, a.late]), [['loan', 'Late', true], ['budget', 'Transport', undefined]]);

  // Recurring: catches up once, never twice
  const first = addMonths(now, -2);
  const rule = { type: 'income', category: 'Salary', amount: 5000, frequency: 'monthly', start_date: first, note: 'Pay' };
  const made = (await call('POST', '/api/recurring', rule)).data;
  const pay = async () => (await get('/api/transactions')).filter((x) => x.note === 'Pay').length;
  const expected = addMonths(first, 2) <= now ? 3 : 2;
  assert.equal(made.added, expected);
  await get('/api/me'); await get('/api/me');
  assert.equal(await pay(), expected);
  await call('PUT', `/api/recurring/${made.id}`, { ...rule, amount: 6000 });
  await call('PUT', `/api/recurring/${made.id}`, { ...rule, start_date: addDays(first, 1) });
  assert.equal(await pay(), expected);
  assert.ok((await get('/api/recurring'))[0].next_date > now);
  assert.equal((await call('POST', '/api/recurring', { ...rule, start_date: '2000-01-01' })).status, 400);

  // Goals
  const goal = (await call('POST', '/api/goals', { name: 'Laptop', target_amount: 1000 })).data.id;
  await call('POST', `/api/goals/${goal}/payments`, { amount: 400 });
  assert.equal((await call('POST', `/api/goals/${goal}/payments`, { amount: -500 })).status, 400);
  await call('POST', `/api/goals/${goal}/payments`, { amount: -100 });
  assert.equal((await get('/api/goals'))[0].saved, 300);

  // Import: one existing match is flagged, the second equal row is not
  const row = { type: 'expense', txn_date: now, amount: 300, note: 'Bus', category: 'Transport' };
  const check = (await call('POST', '/api/import/check', { rows: [row, row, { ...row, amount: 5 }] })).data;
  assert.deepEqual(check.map((c) => c.duplicate), [true, false, false]);
  assert.equal(check[0].category, 'Transport');
  assert.equal((await call('POST', '/api/import', { rows: [{ ...row, amount: 5 }], account_id: cash })).data.added, 1);
  assert.equal((await call('POST', '/api/import', { rows: [{ ...row, txn_date: '2026-02-30' }] })).status, 400);
  const many = Array.from({ length: 2000 }, (_, i) => ({ ...row, amount: i + 1, note: 'Statement line with a fairly long description text' }));
  assert.equal((await call('POST', '/api/import/check', { rows: many })).status, 200);

  // Reports and export, with formula-like text made harmless
  await call('POST', '/api/transactions', { type: 'expense', category: 'Health', amount: 10, txn_date: now, note: '=HYPERLINK("x"),"y"' });
  const rep = await get(`/api/reports?from=${month}&to=${month}`);
  assert.equal(rep.months.find((m) => m.category === 'Transport').total, 305);
  assert.equal((await call('GET', '/api/reports?from=bad&to=2026-01')).status, 400);
  const csv = await get(`/api/export/entries.csv?from=${month}&to=${month}`);
  assert.ok(csv.includes('"\'=HYPERLINK(""x""),""y"""'), csv);
  assert.ok((await get('/api/export/loans.csv')).includes('Lent,Late,500'));

  // Receipts
  const photo = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(500)]);
  const url = `/api/transactions/${entry.id}/receipt`;
  assert.equal((await call('PUT', url, Buffer.from('<svg>nope</svg>'), 'image/jpeg')).status, 400);
  assert.equal((await call('PUT', url, photo, 'image/jpeg')).status, 200);
  assert.equal((await get('/api/transactions')).find((x) => x.id === entry.id).has_receipt, 1);
  assert.equal((await sara('GET', url)).status, 404);
  assert.equal((await sara('PUT', url, photo, 'image/jpeg')).status, 404);
  await call('DELETE', url);
  assert.equal((await call('GET', url)).status, 404);

  // Categories
  const cat = (await call('POST', '/api/categories', { name: 'Pets', type: 'expense' })).data.id;
  assert.equal((await call('POST', '/api/categories', { name: 'pets', type: 'expense' })).status, 400);
  await sara('DELETE', `/api/categories/${cat}`);
  assert.ok((await get('/api/categories')).some((c) => c.name === 'Pets' && c.own));
  await call('DELETE', `/api/categories/${cat}`);
  assert.ok(!(await get('/api/categories')).some((c) => c.name === 'Pets'));

  // The other person sees and changes nothing
  for (const u of ['accounts', 'transfers', 'budgets', 'recurring', 'goals', 'alerts', 'loans', 'transactions']) assert.deepEqual((await sara('GET', `/api/${u}`)).data, [], u);
  for (const u of [`accounts/${cash}`, `recurring/${made.id}`, `goals/${goal}`]) assert.equal((await sara('PUT', `/api/${u}`, rule)).status, 404, u);
  await sara('DELETE', `/api/goals/${goal}`);
  assert.equal((await get('/api/goals')).length, 1);

  // Notifications only go to real push services
  const keys = { p256dh: 'a', auth: 'b' };
  for (const endpoint of ['http://localhost/x', 'https://169.254.169.254/', 'https://fcm.googleapis.com.evil.test/x', 'https://fcm.googleapis.com:8080/x']) {
    assert.equal((await call('POST', '/api/push/subscribe', { subscription: { endpoint, keys } })).status, 400, endpoint);
  }
  assert.equal((await call('POST', '/api/push/subscribe', { subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys } })).status, 200);
});
