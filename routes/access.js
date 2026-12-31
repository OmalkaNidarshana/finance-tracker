// "Request access": a visitor leaves their details and the plan they want, and the admin approves or declines.
const rateLimit = require('express-rate-limit');
const db = require('../db');
const mail = require('../lib/mail');
const plans = require('../lib/plans');
const { readEmail } = require('./signup');

const SIZES = ['', 'Just me', '2-10', '11-50', '51-200', 'More than 200'];
const text = (v, max) => (typeof v === 'string' ? v : '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim().slice(0, max);
const bad = (res, error) => res.status(400).json({ error });

function register(app, requireAdmin, createUser) {
  const limiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false, skipFailedRequests: true, message: { error: 'Too many requests. Please try again later.' } });

  app.post('/api/access-requests', limiter, (req, res) => {
    const b = req.body || {};
    const r = {
      name: text(b.name, 100), email: readEmail(b.email), phone: text(b.phone, 30), company: text(b.company, 120),
      job_title: text(b.job_title, 80), company_size: String(b.company_size || ''), plan: b.plan, message: text(b.message, 1000)
    };
    if (!r.name) return bad(res, 'Enter your name');
    if (!r.email) return bad(res, 'Enter a valid email address');
    if (r.phone && !/^\+?[\d\s().-]{6,}$/.test(r.phone)) return bad(res, 'Enter a valid phone number');
    if (!SIZES.includes(r.company_size)) return bad(res, 'Choose a company size');
    if (typeof r.plan !== 'string' || !plans.byId(r.plan)) return bad(res, 'Choose a plan');
    db.prepare(`INSERT INTO access_requests (name, email, phone, company, job_title, company_size, plan, message)
      VALUES (@name, @email, @phone, @company, @job_title, @company_size, @plan, @message)`).run(r);
    const to = process.env.ACCESS_REQUEST_EMAIL;
    if (to) mail.send(to, 'New access request', `${r.name} (${r.email}) asked for access.\n\nPhone: ${r.phone || '-'}\nCompany: ${r.company || '-'}\nPlan: ${plans.byId(r.plan).name}\nMessage: ${r.message || '-'}\n\nApprove or decline it on the Account page.`);
    res.json({ ok: true });
  });

  const find = (id) => db.prepare('SELECT * FROM access_requests WHERE id = ?').get(id);
  const missing = (res) => res.status(404).json({ error: 'Request not found' });
  const setStatus = (id, status) => db.prepare('UPDATE access_requests SET status = ? WHERE id = ?').run(status, id);

  app.get('/api/admin/access-requests', requireAdmin, (req, res) => {
    res.json(db.prepare("SELECT * FROM access_requests ORDER BY status <> 'new', id DESC LIMIT 200").all().map((r) => ({ ...r, plan_name: (plans.byId(r.plan) || { name: r.plan }).name })));
  });

  // Creates the account with a temporary password, on the plan the admin chose
  app.post('/api/admin/access-requests/:id/approve', requireAdmin, (req, res) => {
    const r = find(req.params.id);
    if (!r) return missing(res);
    if (r.status !== 'new') return bad(res, 'This request was already answered');
    const { username, plan } = req.body || {};
    if (typeof plan !== 'string' || !plans.byId(plan)) return bad(res, 'Choose a plan');
    const owner = db.prepare('SELECT username FROM users WHERE email = ?').get(r.email);
    if (owner) return bad(res, `${r.email} already has an account: ${owner.username}`);
    const made = db.transaction(() => {
      const user = createUser(username, r.email);
      if (user.error) return user;
      plans.setPlan(user.id, plan);
      db.prepare('DELETE FROM signups WHERE email = ?').run(r.email); // a sign-up waiting for the same address is no longer needed
      setStatus(r.id, 'approved');
      return user;
    })();
    if (made.error) return bad(res, made.error);
    res.json(made);
  });
  app.post('/api/admin/access-requests/:id/decline', requireAdmin, (req, res) => {
    const r = find(req.params.id);
    if (!r) return missing(res);
    if (r.status !== 'new') return bad(res, 'This request was already answered');
    setStatus(r.id, 'declined');
    res.json({ ok: true });
  });
  app.delete('/api/admin/access-requests/:id', requireAdmin, (req, res) => {
    db.prepare('DELETE FROM access_requests WHERE id = ?').run(req.params.id);
    res.json({ ok: true });
  });
}

module.exports = { register };
