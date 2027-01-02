// Plans and usage, prices, sign-up and password reset.
(() => {
  'use strict';
  const { $, api, form, toast, escapeHtml, formatDate, openModal, state, showLogin } = window.App;
  const LOOK = { free: ['🌱', 'green'], starter: ['🚀', 'blue'], plus: ['⭐', 'yellow'], unlimited: ['👑', 'violet'] };
  const look = (id) => LOOK[id] || ['💎', 'teal'];
  const limitText = (p) => (p.limit === null ? 'Unlimited records' : `${p.limit.toLocaleString('en-US')} records in total`);

  // ---------------- Plan and usage (Account page) ----------------
  let mine = null;
  async function loadPlan() {
    mine = await api('/api/plan');
    const pct = mine.limit === null ? 0 : Math.min(100, Math.round((mine.used / mine.limit) * 100));
    $('#plan-info').innerHTML = `
      <p class="plan-name">${window.Icons.tile(look(mine.id))} ${mine.name}<span>${mine.price ? `$${mine.price} a month` : mine.id === 'free' ? '$0' : ''}</span></p>
      ${mine.limit === null ? `<p class="hint">Unlimited records. ${mine.used} added so far.</p>` : `
      <span class="progress ${pct >= 100 ? 'over' : pct >= 80 ? 'near' : ''}"><i style="width:${pct}%"></i></span>
      <p><strong>${mine.used} of ${mine.limit}</strong> records used, ${mine.left} left</p>
      <p class="hint">This is a total and does not start again each month. Upgrade to add more. Each income or expense entry is one record. Loans and budgets do not count, and deleting an entry does not give its record back.</p>`}
      ${mine.until ? `<p class="hint">Your plan runs until ${formatDate(mine.until)}.</p>` : ''}`;
    $('#open-plans').classList.toggle('hidden', state.me.isAdmin);
  }

  // ---------------- Prices ----------------
  async function openPrices() {
    let plans;
    try { ({ plans } = await api('/api/plans')); } catch (e) { toast('Prices could not be loaded'); return; }
    const signedIn = !!state.me;
    $('#prices-list').innerHTML = plans.map(p => {
      const current = signedIn && mine && mine.id === p.id;
      return `<div class="price h-${look(p.id)[1]} ${current ? 'current' : ''}"><h3>${window.Icons.tile(look(p.id))}${p.name}${current ? ' <span class="pill">Your plan</span>' : ''}</h3>
        <p class="price-amount">$${p.price}<span> a month</span></p><p>${limitText(p)}</p></div>`;
    }).join('');
    // Online payment is not connected yet: plans are changed by the admin
    const mail = `mailto:${window.BRAND.companyEmail}?subject=${encodeURIComponent(`${window.BRAND.name}: change my plan`)}&body=${encodeURIComponent(`Account: ${signedIn ? state.me.email || state.me.username : ''}\nPlan I would like: `)}`;
    $('#prices-note').innerHTML = `Every plan has all features. <a href="/refunds.html" target="_blank">Refund policy</a>. ${signedIn ? `To change your plan, <a href="${escapeHtml(mail)}">email us</a>.` : 'Start free and change your plan at any time.'}`;
    openModal('#prices-modal', '[data-close]');
  }
  $('#open-plans').addEventListener('click', openPrices);

  // ---------------- Admin: set a person's plan ----------------
  async function editPlan(user, done) {
    const { plans } = await api('/api/plans');
    form({
      title: `Plan for ${user.username}`,
      fields: [
        { id: 'plan', label: 'Plan', type: 'select', options: plans.map(p => [p.id, `${p.name}: ${limitText(p)}, $${p.price}`]), value: user.plan.id },
        { id: 'until', label: 'Last day (optional)', type: 'date', value: user.plan.until, hint: 'After this day the person is on Free again. Leave empty for no end.' }
      ],
      onSubmit: async (v) => { await api(`/api/admin/users/${user.id}/plan`, { method: 'POST', body: v }); toast('Plan saved'); done(); }
    });
  }

  // ---------------- Sign-up and password reset ----------------
  const notice = (text) => { $('#login-notice').textContent = text; $('#login-notice').classList.toggle('hidden', !text); };
  const newPassword = { id: 'password', label: 'Password (at least 8 characters)', type: 'password', autocomplete: 'new-password', required: true };
  const repeat = { id: 'repeat', label: 'Repeat password', type: 'password', autocomplete: 'new-password', required: true };
  const same = (v) => { if (v.password !== v.repeat) throw new Error('The two passwords do not match'); };

  $('#open-signup').addEventListener('click', () => form({
    title: 'Create account',
    submit: 'Create account',
    fields: [
      { id: 'email', label: 'Email', type: 'email', autocomplete: 'email', required: true },
      newPassword, { ...repeat, hint: 'The Free plan has 100 records in total. No card needed. By creating an account you agree to the <a href="/terms.html" target="_blank">terms</a> and <a href="/privacy.html" target="_blank">privacy policy</a>.' }
    ],
    onSubmit: async (v) => {
      same(v);
      await api('/api/signup', { method: 'POST', body: { email: v.email, password: v.password } });
      notice(`Check ${v.email} and open the link we sent to finish creating your account.`);
    }
  }));
  $('#open-forgot').addEventListener('click', () => form({
    title: 'Forgot password',
    submit: 'Send link',
    fields: [{ id: 'email', label: 'Email', type: 'email', autocomplete: 'email', required: true, hint: 'If your account has no email address yet, ask the admin to reset your password.' }],
    onSubmit: async (v) => {
      await api('/api/password/forgot', { method: 'POST', body: v });
      notice(`If an account uses ${v.email}, a link to choose a new password is on its way.`);
    }
  }));

  // Links from emails: /?confirm=... and /?reset=...
  const params = new URLSearchParams(location.search);
  const confirmToken = params.get('confirm'), resetToken = params.get('reset');
  if (confirmToken || resetToken) history.replaceState(null, '', '/');

  async function start() {
    if (confirmToken) {
      let text;
      try {
        const { email } = await api('/api/signup/confirm', { method: 'POST', body: { token: confirmToken } });
        text = `Your account is ready. Log in with ${email}.`;
        if (!state.me) $('#login-username').value = email;
      } catch (err) { text = err.message; }
      if (state.me) toast(text); else notice(text);
    }
    if (resetToken) form({
      title: 'Choose a new password',
      fields: [newPassword, repeat],
      onSubmit: async (v) => {
        same(v);
        await api('/api/password/reset', { method: 'POST', body: { token: resetToken, password: v.password } });
        await api('/api/logout', { method: 'POST' });
        showLogin();
        notice('Your password was changed. Log in with the new one.');
      }
    });
    try {
      const { signup, reset } = await api('/api/plans');
      $('#open-signup').classList.toggle('hidden', !signup);
      $('#signup-links').classList.toggle('hidden', !reset);
    } catch (e) { /* offline */ }
  }

  Object.assign(window.App, { loadPlan, editPlan, start, clearNotice: () => notice(''), notice, limitText, planLook: look });
})();
