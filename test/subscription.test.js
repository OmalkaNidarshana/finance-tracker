const test = require('node:test');
const assert = require('node:assert');
const net = require('node:net');
const path = require('node:path');
const Database = require('better-sqlite3');
const { start, tempDir } = require('./helper');
const { today, addDays } = require('../lib/dates');

const entry = (o) => ({ type: 'expense', category: 'Health', amount: 5, txn_date: today(), ...o });
const rows = (n) => Array.from({ length: n }, (_, i) => entry({ amount: i + 1 }));

// A tiny mail server that keeps every message it is given
async function mailbox() {
  const mails = [];
  const server = net.createServer((sock) => {
    let data = false, buf = '';
    sock.on('error', () => {});
    sock.write('220 test\r\n');
    sock.on('data', (d) => {
      buf += d;
      for (;;) {
        const end = data ? buf.indexOf('\r\n.\r\n') : buf.indexOf('\r\n');
        if (end < 0) return;
        const line = buf.slice(0, end);
        buf = buf.slice(end + (data ? 5 : 2));
        if (data) { mails.push(line.replace(/=\r\n/g, '').replace(/=3D/g, '=')); data = false; sock.write('250 ok\r\n'); } else if (/^DATA/i.test(line)) { data = true; sock.write('354 go\r\n'); } else if (/^QUIT/i.test(line)) sock.end('221 bye\r\n'); else sock.write('250 ok\r\n');
      }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const next = async (count) => {
    for (let i = 0; mails.length < count; i++) { if (i > 50) throw new Error('No email arrived'); await new Promise((r) => setTimeout(r, 50)); }
    return mails[count - 1];
  };
  return { url: `smtp://127.0.0.1:${server.address().port}?ignoreTLS=true`, mails, next, close: () => server.close() };
}

test('record limits', async (t) => {
  const dir = tempDir();
  const s = await start(3467, dir);
  t.after(s.stop);
  const admin = await s.login('admin', 'admin-pass');
  const { id, tempPassword } = (await admin('POST', '/api/admin/users', { email: 'sara@example.com' })).data;
  const sara = await s.login('sara', tempPassword);
  await sara('POST', '/api/me/password', { current: tempPassword, next: 'sara-pass-1' });
  const plan = async () => (await sara('GET', '/api/plan')).data;
  const total = async () => (await sara('GET', '/api/transactions')).data.length;

  assert.deepEqual([(await plan()).id, (await plan()).left], ['free', 100]);
  // A big import is refused whole; one that fits is added
  const big = await sara('POST', '/api/import', { rows: rows(101) });
  assert.equal(big.status, 402);
  assert.match(big.data.error, /adds 101 records, but you have 100 left/);
  assert.deepEqual([await total(), (await plan()).used], [0, 0]);
  await sara('POST', '/api/import', { rows: rows(96) });
  assert.equal((await sara('GET', '/api/alerts')).data[0].kind, 'plan');
  // Deleting does not give a record back
  const one = (await sara('POST', '/api/transactions', entry())).data;
  await sara('DELETE', `/api/transactions/${one.id}`);
  assert.equal((await plan()).used, 97);
  // A backdated recurring rule cannot be used to get around the limit
  const rule = { type: 'income', category: 'Salary', amount: 1, frequency: 'weekly', start_date: addDays(today(), -70) };
  assert.equal((await sara('POST', '/api/recurring', rule)).status, 402);
  assert.deepEqual((await sara('GET', '/api/recurring')).data, []);
  for (let i = 0; i < 3; i++) assert.equal((await sara('POST', '/api/transactions', entry())).status, 200);
  assert.equal((await sara('POST', '/api/transactions', entry())).status, 402);

  // At the limit: editing, loans and loan interest still work
  const mine = (await sara('GET', '/api/transactions')).data[0];
  assert.equal((await sara('PUT', `/api/transactions/${mine.id}`, { note: 'x' })).status, 200);
  const loan = (await sara('POST', '/api/loans', { borrower: 'N', principal: 36500, annual_rate: 10, start_date: '2026-01-01' })).data;
  assert.equal((await sara('POST', `/api/loans/${loan.id}/repayments`, { amount: 5000, repay_date: '2026-04-11', track_interest: true })).status, 200);
  assert.deepEqual([(await plan()).used, (await plan()).left], [101, 0]);
  // So does a rule whose entry falls due by itself
  assert.equal((await sara('POST', '/api/recurring', { ...rule, start_date: addDays(today(), 3) })).status, 200);
  const db = new Database(path.join(dir, 'ledger.db'));
  t.after(() => db.close());
  db.prepare('UPDATE recurring SET start_date = ?, next_date = ?').run(today(), today());
  await sara('GET', '/api/me');
  assert.equal((await plan()).used, 102);

  // Only the admin changes plans, and an ended plan is Free again
  assert.equal((await sara('POST', `/api/admin/users/${id}/plan`, { plan: 'unlimited' })).status, 403);
  assert.equal((await admin('POST', `/api/admin/users/${id}/plan`, { plan: 'gold' })).status, 400);
  assert.equal((await admin('POST', `/api/admin/users/${id}/plan`, { plan: 'starter', until: '2020-01-01' })).status, 400);
  const up = (await admin('POST', `/api/admin/users/${id}/plan`, { plan: 'starter', until: today() })).data;
  assert.deepEqual([up.limit, up.until], [500, today()]);
  assert.equal((await sara('POST', '/api/transactions', entry())).status, 200);
  db.prepare('UPDATE users SET plan_until = ? WHERE id = ?').run(addDays(today(), -1), id);
  assert.equal((await plan()).id, 'free');
  await admin('POST', `/api/admin/users/${id}/plan`, { plan: 'unlimited' });
  assert.equal((await sara('POST', '/api/import', { rows: rows(1100) })).status, 200);
  assert.equal((await plan()).left, null);
  // Without email settings, sign-up is closed
  assert.equal((await sara('GET', '/api/plans')).data.signup, false);
  assert.equal((await sara('POST', '/api/signup', {})).status, 404);
});

test('sign-up and password reset by email', async (t) => {
  const box = await mailbox();
  t.after(box.close);
  const dir = tempDir();
  const s = await start(3468, dir, { SMTP_URL: box.url, MAIL_FROM: 'app@example.com', APP_URL: 'https://app.example/', PUBLIC_SIGNUP: 'true' });
  t.after(s.stop);
  const anon = await s.login('nobody', 'x');
  const me = { email: 'Nimal@Example.com', password: 'nimal-pass-1' };
  const token = (mail, kind) => mail.match(new RegExp(`https://app\\.example/\\?${kind}=([\\w-]+)`))[1];

  for (const wrong of [{ email: 'nope' }, { email: 'a@b.c, d@e.f' }, { password: 'short' }]) {
    assert.equal((await anon('POST', '/api/signup', { ...me, ...wrong })).status, 400, JSON.stringify(wrong));
  }
  assert.equal((await anon('POST', '/api/signup', me)).status, 200);
  const link = token(await box.next(1), 'confirm');
  assert.equal((await (await s.login(me.email, me.password))('GET', '/api/me')).data.authed, false); // not before confirming
  assert.equal((await anon('POST', '/api/signup/confirm', { token: 'x' })).status, 400);
  assert.equal((await anon('POST', '/api/signup/confirm', { token: link })).data.email, 'nimal@example.com');
  assert.equal((await anon('POST', '/api/signup/confirm', { token: link })).status, 400); // works once
  const nimal = await s.login(me.email, me.password);
  assert.deepEqual([(await nimal('GET', '/api/me')).data.isAdmin, (await nimal('GET', '/api/plan')).data.id], [false, 'free']);

  // An address that is already used gets the same answer, but no confirmation link
  assert.deepEqual((await anon('POST', '/api/signup', me)).data, { ok: true });
  assert.ok(!(await box.next(2)).includes('confirm='));

  // Reset: unknown addresses look the same, and the old password and sessions stop working
  assert.deepEqual((await anon('POST', '/api/password/forgot', { email: 'who@example.com' })).data, { ok: true });
  await anon('POST', '/api/password/forgot', { email: me.email });
  const reset = token(await box.next(3), 'reset');
  assert.equal((await anon('POST', '/api/password/reset', { token: reset, password: 'short' })).status, 400);
  assert.equal((await anon('POST', '/api/password/reset', { token: reset, password: 'new-pass-22' })).status, 200);
  assert.equal((await anon('POST', '/api/password/reset', { token: reset, password: 'new-pass-33' })).status, 400);
  assert.equal((await nimal('GET', '/api/me')).data.authed, false);
  assert.equal((await (await s.login('nimal', me.password))('GET', '/api/me')).data.authed, false);
  assert.equal((await (await s.login('nimal', 'new-pass-22'))('GET', '/api/me')).data.authed, true);

  // Expired links fail, and one address cannot be flooded
  await anon('POST', '/api/password/forgot', { email: me.email });
  const late = token(await box.next(4), 'reset');
  const db = new Database(path.join(dir, 'ledger.db'));
  t.after(() => db.close());
  db.prepare('UPDATE password_resets SET expires = 1').run();
  assert.equal((await anon('POST', '/api/password/reset', { token: late, password: 'new-pass-44' })).status, 400);
  let last; for (let i = 0; i < 5; i++) last = await anon('POST', '/api/password/forgot', { email: 'who@example.com' });
  assert.equal(last.status, 429);
});

test('access by email: request, approval, temporary password and link', async (t) => {
  const box = await mailbox();
  t.after(box.close);
  const s = await start(3469, tempDir(), { SMTP_URL: box.url, MAIL_FROM: 'app@example.com', APP_URL: 'https://app.example', ACCESS_REQUEST_EMAIL: '' });
  t.after(s.stop);
  const anon = await s.login('nobody', 'x');
  const link = (mail) => mail.match(/https:\/\/app\.example\/\?reset=([\w-]+)/)[1];
  const works = async (name, pw) => (await (await s.login(name, pw))('GET', '/api/me')).data.authed;

  // Email alone does not open public sign-up, which would skip the approval
  const { signup, reset } = (await anon('GET', '/api/plans')).data;
  assert.deepEqual([signup, reset], [false, true]);
  assert.equal((await anon('POST', '/api/signup', { email: 'a@example.com', password: 'long-enough-1' })).status, 404);

  // We hear about a request, and can answer the person directly
  await anon('POST', '/api/access-requests', { name: 'Sara Silva', email: 'sara@example.com', plan: 'plus' });
  const note = await box.next(1);
  assert.match(note, /^To: info@anovextechnologies\.com/m);
  assert.match(note, /^Reply-To: sara@example\.com/m);

  // Approving emails the temporary password and the link
  const admin = await s.login('admin', 'admin-pass');
  const [request] = (await admin('GET', '/api/admin/access-requests')).data;
  const made = (await admin('POST', `/api/admin/access-requests/${request.id}/approve`, { plan: 'plus' })).data;
  assert.equal(made.emailed, true);
  const invite = await box.next(2);
  assert.match(invite, /^To: sara@example\.com/m);
  assert.ok(invite.includes(made.tempPassword));
  assert.equal(await works('SARA@example.com', made.tempPassword), true);
  assert.equal((await anon('POST', '/api/password/reset', { token: link(invite), password: 'sara-pass-1' })).status, 200);
  assert.equal(await works('sara@example.com', made.tempPassword), false);
  const sara = await s.login('sara@example.com', 'sara-pass-1');
  assert.equal((await sara('GET', '/api/me')).data.mustChangePassword, false);

  // Choosing a password after logging in with the temporary one also ends the link
  const again = (await admin('POST', `/api/admin/users/${made.id}/reset`)).data;
  const second = link(await box.next(3));
  const sara2 = await s.login('sara@example.com', again.tempPassword);
  assert.equal((await sara2('POST', '/api/me/password', { current: again.tempPassword, next: 'sara-pass-2' })).status, 200);
  assert.equal((await anon('POST', '/api/password/reset', { token: second, password: 'stolen-pass-1' })).status, 400);

  // The same name at another address is a different person; the same address is refused
  assert.equal((await admin('POST', '/api/admin/users', { email: 'Sara@example.com' })).status, 400);
  assert.equal((await admin('POST', '/api/admin/users', { email: 'sara@other.example' })).data.username, 'sara2');

  // An older account gets an email to log in with, and its username keeps working
  const adminId = (await admin('GET', '/api/admin/users')).data.find((u) => u.is_admin).id;
  const setEmail = (call, email) => call('POST', `/api/admin/users/${adminId}/email`, { email });
  assert.equal((await setEmail(sara2, 'x@example.com')).status, 403);
  for (const wrong of ['nope', 'sara@example.com']) assert.equal((await setEmail(admin, wrong)).status, 400);
  assert.equal((await setEmail(admin, 'Boss@Example.com')).data.email, 'boss@example.com');
  for (const name of ['boss@example.com', 'admin']) assert.equal(await works(name, 'admin-pass'), true);
});

test('a failed email is reported to the admin', async (t) => {
  const s = await start(3470, tempDir(), { SMTP_URL: 'smtp://127.0.0.1:1', MAIL_FROM: 'app@example.com', APP_URL: 'https://app.example' });
  t.after(s.stop);
  const admin = await s.login('admin', 'admin-pass');
  const made = await admin('POST', '/api/admin/users', { email: 'sara@example.com' });
  assert.deepEqual([made.status, made.data.emailed], [200, false]);
  assert.ok(made.data.tempPassword);
});
