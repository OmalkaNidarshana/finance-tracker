// Login page extras: the read-only demo, "Request access", and the admin's list of requests.
(() => {
  'use strict';
  const { $, $$, api, form, toast, escapeHtml, formatDate, state, limitText, planLook, startSession, logout, showTempPassword, notice } = window.App;
  const Icons = window.Icons;
  let plans = [];
  const loadPlans = async () => { if (!plans.length) ({ plans } = await api('/api/plans')); return plans; };

  // ---------------- Plans on the login page ----------------
  async function showPlans() {
    try { await loadPlans(); } catch (e) { return; } // offline: the section stays hidden
    $('#login-plans-list').innerHTML = plans.map(p => `
      <div class="login-plan h-${planLook(p.id)[1]}">
        ${Icons.tile(planLook(p.id))}
        <div><h3>${escapeHtml(p.name)}</h3><p>${limitText(p)}</p></div>
        <p class="login-plan-price">$${p.price}<span> a month</span></p>
        <button type="button" class="btn" data-request="${p.id}">Choose ${escapeHtml(p.name)}</button>
      </div>`).join('');
    $('#login-plans').classList.remove('hidden');
  }

  // ---------------- Read-only demo ----------------
  $$('[data-demo]').forEach(btn => btn.addEventListener('click', async () => {
    btn.disabled = true;
    try {
      await api('/api/demo', { method: 'POST' });
      notice('');
      await startSession();
    } catch (err) { toast(err.message === 'offline' ? 'You are offline' : err.message); }
    btn.disabled = false;
  }));
  $('#demo-exit').addEventListener('click', logout);

  // ---------------- Request access ----------------
  async function requestAccess(planId) {
    try { await loadPlans(); } catch (e) { toast('The form could not be opened. Check your connection.'); return; }
    form({
      title: 'Request access',
      submit: 'Send request',
      wide: true,
      public: true,
      fields: [
        { type: 'heading', label: 'About you', icon: ['👤', 'blue'] },
        { id: 'name', label: 'Full name', autocomplete: 'name', required: true, max: 100 },
        { id: 'email', label: 'Email', type: 'email', autocomplete: 'email', required: true, half: true, max: 254 },
        { id: 'phone', label: 'Phone (optional)', type: 'tel', autocomplete: 'tel', half: true, max: 30 },
        { type: 'heading', label: 'Your company, if you have one', icon: ['🏢', 'violet'] },
        { id: 'company', label: 'Company name (optional)', autocomplete: 'organization', max: 120 },
        { id: 'job_title', label: 'Your role (optional)', autocomplete: 'organization-title', half: true, max: 80 },
        { id: 'company_size', label: 'Company size (optional)', type: 'select', half: true, options: [['', 'Not given'], ...['Just me', '2-10', '11-50', '51-200', 'More than 200'].map(v => [v, v])] },
        { type: 'heading', label: 'Subscription plan', icon: ['💎', 'orange'] },
        { id: 'plan', label: 'Subscription plan', type: 'cards', value: planId || 'free', options: plans.map(p => ({ value: p.id, icon: planLook(p.id), title: p.name, price: `$${p.price} a month`, text: limitText(p) })) },
        { id: 'message', label: 'Message (optional)', placeholder: 'Anything we should know?', max: 1000, hint: 'We use these details only to answer your request. See the <a href="/privacy.html" target="_blank">privacy policy</a>.' }
      ],
      onSubmit: async (v) => {
        await api('/api/access-requests', { method: 'POST', body: v });
        const text = `Thank you, ${v.name}. Your request was sent and we will contact you at ${v.email}.`;
        if (state.me) toast(text, 6000); else notice(text);
      }
    });
  }
  document.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-request]');
    if (btn) requestAccess(btn.dataset.request);
  });

  $('#password-show').addEventListener('click', (e) => {
    const input = $('#login-password'), show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    e.currentTarget.textContent = show ? 'Hide' : 'Show';
    e.currentTarget.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  });

  // ---------------- Admin: answer requests (Account page) ----------------
  const LABEL = { new: ['New', ''], approved: ['✅ Approved', 'good'], declined: ['Declined', ''] };
  let requests = [], afterApprove = () => {};
  async function loadRequests(done) {
    if (done) afterApprove = done;
    requests = await api('/api/admin/access-requests');
    $('#requests-list').innerHTML = requests.length ? requests.map(r => {
      const open = r.status === 'new';
      const company = [r.company, r.job_title, r.company_size && `${r.company_size}${/\d/.test(r.company_size) ? ' people' : ''}`].filter(Boolean).map(escapeHtml).join(' · ');
      return `<div class="user-row">
        ${Icons.avatar(r.name)}
        <div class="user-main">
          <span class="user-name">${escapeHtml(r.name)}</span> <span class="pill">${escapeHtml(r.plan_name)}</span> <span class="pill ${LABEL[r.status][1]}">${LABEL[r.status][0]}</span>
          <div class="user-meta"><a href="mailto:${escapeHtml(encodeURIComponent(r.email).replace('%40', '@'))}">${escapeHtml(r.email)}</a>${r.phone ? ` · ${escapeHtml(r.phone)}` : ''} · ${formatDate(r.created_at.slice(0, 10))}</div>
          ${company ? `<div class="user-meta">🏢 ${company}</div>` : ''}
          ${r.message ? `<div class="user-meta">💬 ${escapeHtml(r.message)}</div>` : ''}
        </div>
        <div class="user-actions">
          ${open ? `<button class="btn-link" data-act="approve" data-id="${r.id}">Approve</button><button class="btn-link danger" data-act="decline" data-id="${r.id}">Decline</button>` : `<button class="btn-link danger" data-act="remove" data-id="${r.id}">Remove from list</button>`}
        </div></div>`;
    }).join('') : Icons.empty('📬', 'No requests yet. They come from "Request access" on the login page and in the demo.');
  }
  async function approve(r) {
    await loadPlans();
    const suggested = r.email.split('@')[0].replace(/[^A-Za-z0-9._-]/g, '').slice(0, 32);
    let made;
    form({
      title: `Approve ${r.name}`,
      submit: 'Create account',
      fields: [
        { id: 'username', label: 'Username', value: suggested, autocomplete: 'off', required: true },
        { id: 'plan', label: 'Plan', type: 'select', options: plans.map(p => [p.id, `${p.name}: ${limitText(p)}, $${p.price}`]), value: r.plan, hint: 'You get a temporary password to send them. They choose their own at first login.' }
      ],
      onSubmit: async (v) => { made = await api(`/api/admin/access-requests/${r.id}/approve`, { method: 'POST', body: v }); },
      onDone: () => { showTempPassword(made.username, made.tempPassword, 'Account created'); loadRequests(); afterApprove(); }
    });
  }
  $('#requests-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const r = requests.find(x => x.id == btn.dataset.id), url = `/api/admin/access-requests/${r.id}`;
    try {
      if (btn.dataset.act === 'approve') { await approve(r); return; }
      if (btn.dataset.act === 'decline') {
        if (!confirm(`Decline the request from ${r.name}? They are not told automatically.`)) return;
        await api(`${url}/decline`, { method: 'POST' });
      } else {
        if (!confirm(`Remove the request from ${r.name}? Their account, if they have one, is kept.`)) return;
        await api(url, { method: 'DELETE' });
      }
      loadRequests();
    } catch (err) { toast(err.message); }
  });

  window.App.loadRequests = loadRequests;
  showPlans();
})();
