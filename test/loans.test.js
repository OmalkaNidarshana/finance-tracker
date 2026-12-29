const test = require('node:test');
const assert = require('node:assert');
const { loanSchedule } = require('../lib/schedule');
const { addMonths, isDate } = require('../lib/dates');
const { start } = require('./helper');

const loan = (o) => ({ principal: 120000, annual_rate: 0, start_date: '2026-01-01', due_date: '2026-02-01', installments: 12, status: 'active', ...o });

test('dates', () => {
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(addMonths('2026-01-31', 2), '2026-03-31');
  assert.equal(addMonths('2026-11-30', 3), '2027-02-28');
  assert.equal(isDate('2026-02-30'), false);
});

test('instalments: paid, part-paid and overdue', () => {
  const s = loanSchedule(loan(), [{ id: 1, amount: 15000, repay_date: '2026-02-01' }], '2026-04-15');
  assert.equal(s.rows.length, 12);
  assert.deepEqual(s.rows.slice(0, 4).map((r) => [r.date, r.remaining, r.status]),
    [['2026-02-01', 0, 'paid'], ['2026-03-01', 5000, 'overdue'], ['2026-04-01', 10000, 'overdue'], ['2026-05-01', 10000, 'due']]);
  assert.equal(s.overdueAmount, 15000);
  assert.equal(s.overdueSince, '2026-03-01');
});

test('instalments with interest cover the whole loan', () => {
  const s = loanSchedule(loan({ annual_rate: 12 }), [], '2026-01-15');
  assert.equal(s.rows[0].amount, 10661.85); // standard 12-month payment at 1% a month
  assert.ok(Math.abs(s.rows[11].amount - 10661.85) < 0.2);
});

test('single due date includes interest up to that day; a settled loan owes nothing', () => {
  const one = loan({ annual_rate: 10, installments: 1, due_date: '2027-01-01', principal: 1000 });
  assert.equal(loanSchedule(one, [], '2026-06-01').next.remaining, 1100);
  assert.equal(loanSchedule({ ...one, status: 'closed' }, [], '2028-01-01').next, null);
  assert.equal(loanSchedule(loan({ due_date: null }), [], '2026-06-01'), null);
});

test('loan API', async (t) => {
  const s = await start(3461);
  t.after(s.stop);
  const call = await s.login('admin', 'admin-pass');
  const make = async (o) => (await call('POST', '/api/loans', { borrower: 'Nimal', principal: 36500, annual_rate: 10, start_date: '2026-01-01', ...o })).data;

  const l = await make();
  let r = (await call('POST', `/api/loans/${l.id}/repayments`, { amount: 5000, repay_date: '2026-04-11', track_interest: true })).data; // 100 days
  assert.equal(r.repayments[0].interest, 1000);
  assert.equal(r.calc.outstandingPrincipal, 32500);
  let e = (await call('GET', '/api/transactions')).data;
  assert.deepEqual([e.length, e[0].type, e[0].category, e[0].amount], [1, 'income', 'Interest Received', 1000]);

  // Editing the rate keeps the income entry in step
  assert.equal((await call('PUT', `/api/loans/${l.id}`, { annual_rate: 20 })).data.annual_rate, 20);
  assert.equal((await call('GET', '/api/transactions')).data[0].amount, 2000);
  assert.equal((await call('PUT', `/api/transactions/${e[0].id}`, { amount: 1 })).status, 400);
  assert.equal((await call('PUT', `/api/transactions/${e[0].id}`, { note: 'mine' })).status, 200);

  // Deleting the payment removes its entry
  await call('DELETE', `/api/loans/${l.id}/repayments/${r.repayments[0].id}`);
  assert.equal((await call('GET', '/api/transactions')).data.length, 0);

  // Deleting the entry does not bring it back on the next change
  await call('POST', `/api/loans/${l.id}/repayments`, { amount: 5000, repay_date: '2026-04-11', track_interest: true });
  e = (await call('GET', '/api/transactions')).data;
  await call('DELETE', `/api/transactions/${e[0].id}`);
  await call('PUT', `/api/loans/${l.id}`, { annual_rate: 15 });
  assert.equal((await call('GET', '/api/transactions')).data.length, 0);

  // Without the option (older clients) no entry is made
  const plain = await make({ borrower: 'Plain' });
  await call('POST', `/api/loans/${plain.id}/repayments`, { amount: 5000, repay_date: '2026-04-11' });
  assert.equal((await call('GET', '/api/transactions')).data.length, 0);

  // Money I owe: interest is an expense and stays out of "owed to you"
  const debt = await make({ borrower: 'Bank', direction: 'borrowed' });
  await call('POST', `/api/loans/${debt.id}/repayments`, { amount: 2000, repay_date: '2026-04-11', track_interest: true });
  assert.equal((await call('GET', '/api/transactions')).data[0].category, 'Interest Paid');
  const sum = (await call('GET', '/api/loans/summary')).data;
  assert.deepEqual([sum.activeLoans, sum.borrowedLoans], [2, 1]);

  // Settling, then raising the principal, reopens it
  const free = await make({ annual_rate: 0, principal: 100 });
  r = (await call('POST', `/api/loans/${free.id}/repayments`, { amount: 100, repay_date: '2026-02-01' })).data;
  assert.equal(r.status, 'closed');
  assert.equal((await call('PUT', `/api/loans/${free.id}`, { principal: 200 })).data.status, 'active');

  // Deleting a loan keeps entries already recorded
  await call('DELETE', `/api/loans/${debt.id}`);
  assert.equal((await call('GET', '/api/transactions')).data.length, 1);

  for (const bad of [{ principal: -1 }, { start_date: 'x' }, { due_date: '2025-01-01' }, { installments: 3 }, { direction: 'x' }]) {
    assert.equal((await call('POST', '/api/loans', { borrower: 'A', principal: 1, start_date: '2026-01-01', ...bad })).status, 400, JSON.stringify(bad));
  }
  assert.equal((await call('POST', `/api/loans/${l.id}/repayments`, { amount: 5, repay_date: '2025-01-01' })).status, 400);
});
