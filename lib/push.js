// Phone/desktop notifications (Web Push) for loan due dates.
const webpush = require('web-push');
const db = require('../db');
const { today, addDays } = require('./dates');

const get = db.prepare('SELECT value FROM settings WHERE key = ?');
const put = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');

// The key pair identifies this server to the browser push services. Made once, kept in the database.
function vapid() {
  const saved = get.get('vapid_keys');
  if (saved) return JSON.parse(saved.value);
  const keys = webpush.generateVAPIDKeys();
  put.run('vapid_keys', JSON.stringify(keys));
  return keys;
}
const keys = vapid();
webpush.setVapidDetails('https://anovexfinance.com', keys.publicKey, keys.privateKey);

// Subscriptions come from the browser, so only accept addresses of the real push services.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/, /\.push\.apple\.com$/];
function validSubscription(s) {
  try {
    const u = new URL(s.endpoint);
    return u.protocol === 'https:' && !u.port && PUSH_HOSTS.some((h) => h.test(u.hostname))
      && typeof s.keys.p256dh === 'string' && typeof s.keys.auth === 'string';
  } catch (e) { return false; }
}

async function sendToUser(userId, message) {
  const subs = db.prepare('SELECT * FROM push_subscriptions WHERE user_id = ?').all(userId);
  let sent = 0;
  for (const s of subs) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(message), { timeout: 10000 });
      sent++;
    } catch (e) {
      // 404/410: the person removed the app or blocked notifications on that device
      if (e.statusCode === 404 || e.statusCode === 410) db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(s.id);
      else console.error('[anovex-finance] Notification failed:', e.statusCode || e.message);
    }
  }
  return sent;
}

const money = (n) => `Rs ${Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// Remind three days ahead, on the day, then once a week while a payment is late.
function reminderFor(loan, now) {
  const s = loan.schedule;
  if (loan.status !== 'active' || !s || !s.next) return null;
  const { date, remaining } = s.next;
  const who = loan.direction === 'borrowed' ? `You owe ${loan.borrower}` : `${loan.borrower} owes you`;
  if (date === addDays(now, 3)) return `${who} ${money(remaining)}, due in 3 days`;
  if (date === now) return `${who} ${money(remaining)}, due today`;
  if (s.overdueSince) {
    const days = Math.round((new Date(now) - new Date(s.overdueSince)) / 86400000);
    if (days === 1 || days % 7 === 0) return `${who} ${money(s.overdueAmount)}, ${days} ${days === 1 ? 'day' : 'days'} late`;
  }
  return null;
}

// Called hourly; each person gets at most one reminder a day, from 8 am server time.
async function sendReminders(loansOf, send = sendToUser, hour = new Date().getHours()) {
  if (hour < 8) return;
  const now = today();
  const users = db.prepare(`SELECT id FROM users WHERE disabled = 0 AND (last_reminder IS NULL OR last_reminder <> ?)
    AND id IN (SELECT user_id FROM push_subscriptions)`).all(now);
  for (const { id } of users) {
    db.prepare('UPDATE users SET last_reminder = ? WHERE id = ?').run(now, id);
    const lines = loansOf(id).map((l) => reminderFor(l, now)).filter(Boolean);
    if (lines.length) await send(id, { title: 'Loan payments', body: lines.join('\n'), view: 'loans' });
  }
}

module.exports = { publicKey: keys.publicKey, validSubscription, sendToUser, sendReminders, reminderFor };
