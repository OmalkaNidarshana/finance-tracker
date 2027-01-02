const test = require('node:test');
const assert = require('node:assert');
const { start } = require('./helper');
const { today } = require('../lib/dates');

test('demo is read-only and separate', async (t) => {
  const s = await start(3481);
  t.after(s.stop);
  const guest = await s.login('nobody', 'wrong'); // a client that is not signed in
  assert.equal((await guest('GET', '/api/transactions')).status, 401);
  assert.equal((await guest('POST', '/api/demo')).status, 200);
  const me = (await guest('GET', '/api/me')).data;
  assert.deepEqual([me.username, me.isDemo, me.isAdmin], ['Guest', true, false]);

  // Every page has something to show
  const month = today().slice(0, 7);
  for (const url of ['/api/transactions', '/api/loans', '/api/accounts', '/api/transfers', `/api/budgets?month=${month}`, '/api/recurring', '/api/goals', '/api/categories']) {
    const r = await guest('GET', url);
    assert.equal(r.status, 200, url);
    assert.ok(r.data.length > 0, url);
  }
  assert.ok((await guest('GET', '/api/transactions')).data.every((x) => x.txn_date <= today()));
  assert.ok((await guest('GET', '/api/summary')).data.income > 0);
  assert.ok((await guest('GET', '/api/accounts')).data.find((x) => x.kind === 'cash').balance > 0); // a wallet cannot hold less than nothing

  // Nothing can be changed, and the Account and admin parts stay closed
  const count = (await guest('GET', '/api/transactions')).data.length;
  const { id } = (await guest('GET', '/api/transactions')).data[0];
  const loan = (await guest('GET', '/api/loans')).data[0];
  for (const [method, url, body] of [
    ['POST', '/api/transactions', { type: 'income', category: 'Salary', amount: 1, txn_date: today() }], ['PUT', `/api/transactions/${id}`, { amount: 1 }], ['DELETE', `/api/transactions/${id}`],
    ['POST', '/api/loans', {}], ['POST', `/api/loans/${loan.id}/repayments`, { amount: 1, repay_date: today() }], ['DELETE', `/api/loans/${loan.id}`],
    ['POST', '/api/import', { rows: [] }], ['POST', '/api/accounts', {}], ['POST', '/api/categories', { name: 'X', type: 'income' }], ['POST', '/api/push/subscribe', {}],
    ['POST', '/api/me/password', { current: '!', next: 'long-enough-1' }], ['GET', '/api/plan'], ['GET', '/API/Plan/'], ['GET', '/api/admin/users'], ['GET', '/api/admin/access-requests']
  ]) assert.equal((await guest(method, url, body)).status, 403, `${method} ${url}`);
  assert.equal((await guest('GET', '/api/transactions')).data.length, count);

  // The admin does not see it as a person, and it has no password
  const admin = await s.login('admin', 'admin-pass');
  assert.deepEqual((await admin('GET', '/api/admin/users')).data.map((u) => u.username), ['admin']);
  assert.equal((await admin('GET', '/api/transactions')).data.length, 0);
  for (const uid of [2, 3]) assert.equal((await admin('POST', `/api/admin/users/${uid}/reset`)).status, 404);
  const pw = await s.login('demo guest', '!');
  assert.equal((await pw('GET', '/api/transactions')).status, 401);
});

test('access requests', async (t) => {
  const s = await start(3482);
  t.after(s.stop);
  const visitor = await s.login('nobody', 'wrong');
  const ask = (o) => visitor('POST', '/api/access-requests', { name: 'Sara Silva', email: 'Sara@Example.com', phone: '+94 77 123 4567', company: 'Silva Traders', job_title: 'Owner', company_size: '2-10', plan: 'plus', message: 'Hello', ...o });
  for (const o of [{ name: ' ' }, { email: 'nope' }, { plan: 'gold' }, { plan: '' }, { plan: ['plus'] }, { phone: 'call me' }, { company_size: 'huge' }]) assert.equal((await ask(o)).status, 400, JSON.stringify(o));
  assert.equal((await ask()).status, 200);
  assert.equal((await ask({ name: 'Only Me', email: 'me@example.com', phone: '', company: '', job_title: '', company_size: '', message: '', plan: 'free' })).status, 200);
  assert.equal((await visitor('GET', '/api/admin/access-requests')).status, 401);

  const admin = await s.login('admin', 'admin-pass');
  assert.deepEqual((await admin('GET', '/api/alerts')).data[0], { kind: 'request', count: 2 });
  const [solo, sara] = (await admin('GET', '/api/admin/access-requests')).data;
  assert.deepEqual([sara.email, sara.company, sara.plan_name, sara.status], ['sara@example.com', 'Silva Traders', 'Plus', 'new']);

  const url = `/api/admin/access-requests/${sara.id}/approve`;
  assert.equal((await admin('POST', url, { plan: 'gold' })).status, 400); // the request stays open
  const made = await admin('POST', url, { plan: 'plus' });
  assert.equal(made.status, 200);
  assert.equal(made.data.emailed, false); // no email settings here, so the admin has to pass it on
  assert.equal((await admin('POST', url, { plan: 'plus' })).status, 400);
  const user = await s.login('Sara@Example.com', made.data.tempPassword);
  assert.equal((await user('GET', '/api/me')).data.mustChangePassword, true);
  const row = (await admin('GET', '/api/admin/users')).data.find((u) => u.username === 'sara');
  assert.deepEqual([row.email, row.plan.id], ['sara@example.com', 'plus']);

  assert.equal((await admin('POST', `/api/admin/access-requests/${solo.id}/decline`)).status, 200);
  assert.equal((await admin('GET', '/api/alerts')).data.length, 0);
  await admin('DELETE', `/api/admin/access-requests/${solo.id}`);
  await admin('DELETE', `/api/admin/users/${row.id}`, { username: 'sara' }); // their request goes with them
  assert.deepEqual((await admin('GET', '/api/admin/access-requests')).data, []);
});
