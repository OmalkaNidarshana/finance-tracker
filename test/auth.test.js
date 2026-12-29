const test = require('node:test');
const assert = require('node:assert');
const Keygrip = require('keygrip');
const { start, tempDir } = require('./helper');

const signIn = (base, headers = {}) => fetch(`${base}/api/login`, {
  method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ username: 'admin', password: 'admin-pass' })
});
const cookieOf = (res) => res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
const authed = async (base, cookie) => (await (await fetch(`${base}/api/me`, { headers: { cookie } })).json()).authed;

test('login works over http, and the cookie is secure over https', async (t) => {
  const s = await start(3464, undefined, { NODE_ENV: 'production' });
  t.after(s.stop);
  const plain = await signIn(s.base);
  assert.ok(!/;\s*secure/i.test(plain.headers.getSetCookie().join()));
  assert.equal(await authed(s.base, cookieOf(plain)), true);
  const https = (await signIn(s.base, { 'X-Forwarded-Proto': 'https' })).headers.getSetCookie();
  assert.ok(https.length && https.every((c) => /;\s*secure/i.test(c)));
});

test('without a real SESSION_SECRET, published values cannot forge a login', async (t) => {
  const dir = tempDir();
  const placeholder = 'change-this-to-a-long-random-string';
  let s = await start(3465, dir, { SESSION_SECRET: '' });
  t.after(() => s.stop());
  const cookie = cookieOf(await signIn(s.base));
  const value = cookie.match(/ledger_session=([^;]+)/)[1];
  for (const secret of ['change-me-please-change-me', placeholder]) {
    const sig = new Keygrip([secret]).sign(`ledger_session=${value}`);
    assert.equal(await authed(s.base, `ledger_session=${value}; ledger_session.sig=${sig}`), false);
  }
  await s.stop();
  s = await start(3465, dir, { SESSION_SECRET: placeholder }); // the placeholder counts as not set
  assert.equal(await authed(s.base, cookie), true); // still signed in after a restart
});

test('invalid entry edits are refused and change nothing', async (t) => {
  const s = await start(3466);
  t.after(s.stop);
  const call = await s.login('admin', 'admin-pass');
  const e = (await call('POST', '/api/transactions', { type: 'expense', category: 'Health', amount: 10, txn_date: '2026-01-05' })).data;
  for (const bad of [{ amount: -5 }, { amount: 0 }, { amount: 'x' }, { amount: null }, { type: 'other' }, { type: '' }]) {
    assert.equal((await call('PUT', `/api/transactions/${e.id}`, bad)).status, 400, JSON.stringify(bad));
  }
  assert.deepEqual((await call('GET', '/api/transactions')).data, [e]);
  assert.equal((await call('PUT', `/api/transactions/${e.id}`, { amount: '12.5' })).data.amount, 12.5);
  assert.equal((await call('PUT', `/api/transactions/${e.id}`, { note: 'only' })).data.amount, 12.5);
});
