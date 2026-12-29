(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const CURRENCY = 'Rs';
  const fmt = (n) => `${CURRENCY} ${Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const todayStr = () => new Date().toISOString().slice(0, 10);

  let state = {
    view: 'dashboard',
    month: new Date().toISOString().slice(0, 7),
    me: null,
    categories: [],
    txnFilter: { type: '' }
  };

  // ---------------- API helper ----------------
  async function api(path, opts = {}) {
    const res = await fetch(path, {
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      ...opts,
      body: opts.body ? JSON.stringify(opts.body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && path !== '/api/login') {
      showLogin();
      throw new Error('Not authenticated');
    }
    if (res.status === 403 && data.mustChangePassword) {
      state.me = { ...(state.me || {}), mustChangePassword: true };
      lockToAccount();
      throw new Error(data.error);
    }
    if (!res.ok) throw new Error(data.error || 'Request failed');
    return data;
  }

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.add('hidden'), 2600);
  }

  // ---------------- Auth ----------------
  async function checkAuth() {
    try {
      const me = await api('/api/me');
      if (me.authed) { state.me = me; showApp(); return true; }
    } catch (e) { /* ignore */ }
    showLogin();
    return false;
  }

  function showLogin() {
    state.me = null;
    $('#app').classList.remove('locked');
    $('#login-screen').classList.remove('hidden');
    $('#app').classList.add('hidden');
  }

  async function showApp() {
    $('#login-screen').classList.add('hidden');
    $('#app').classList.remove('hidden');
    $('#account-username').textContent = state.me.username;
    $('#admin-panel').classList.toggle('hidden', !state.me.isAdmin);
    if (state.me.mustChangePassword) { lockToAccount(); return; }
    $('#app').classList.remove('locked');
    await loadCategories();
    setView('dashboard');
  }

  // A user with a temporary password can only see the Account page until they change it.
  function lockToAccount() {
    $('#app').classList.add('locked');
    $('#must-change-banner').classList.remove('hidden');
    $('#pw-current-label').textContent = 'Temporary password';
    setView('account');
  }

  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = $('#login-username').value.trim();
    const password = $('#login-password').value;
    const errBox = $('#login-error');
    errBox.classList.add('hidden');
    try {
      await api('/api/login', { method: 'POST', body: { username, password } });
      $('#login-password').value = '';
      state.me = await api('/api/me');
      showApp();
    } catch (err) {
      errBox.textContent = err.message || 'Login failed';
      errBox.classList.remove('hidden');
    }
  });

  async function logout() {
    try { await api('/api/logout', { method: 'POST' }); } catch (e) { /* already signed out */ }
    showLogin();
  }
  $('#logout-btn').addEventListener('click', logout);
  $('#account-logout').addEventListener('click', logout);

  // ---------------- Navigation ----------------
  function setView(view) {
    state.view = view;
    $$('.view').forEach(v => v.classList.add('hidden'));
    $(`#view-${view}`).classList.remove('hidden');
    $$('.nav-tab').forEach(b => b.classList.toggle('active', b.dataset.view === view));
    $$('.bnav-btn').forEach(b => b.classList.toggle('active', b.dataset.view === view));
    if (view === 'dashboard') loadDashboard();
    if (view === 'transactions') loadTransactions();
    if (view === 'loans') loadLoans();
    if (view === 'account') loadAccount();
  }
  $$('.nav-tab, .bnav-btn').forEach(btn => btn.addEventListener('click', () => setView(btn.dataset.view)));

  // ---------------- Categories ----------------
  async function loadCategories() {
    state.categories = await api('/api/categories');
  }
  function populateCategorySelect(type) {
    const sel = $('#txn-category');
    sel.innerHTML = '';
    state.categories.filter(c => c.type === type).forEach(c => {
      const opt = document.createElement('option');
      opt.value = c.name; opt.textContent = c.name;
      sel.appendChild(opt);
    });
  }

  // ---------------- Dashboard ----------------
  function monthLabel(m) {
    const [y, mo] = m.split('-').map(Number);
    return new Date(y, mo - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  }

  async function loadDashboard() {
    $('#dash-month-label').textContent = monthLabel(state.month);
    $('#month-current').textContent = monthLabel(state.month).split(' ')[0];

    const [summary, loanSummary, recent] = await Promise.all([
      api(`/api/summary?month=${state.month}`),
      api('/api/loans/summary'),
      api(`/api/transactions?month=${state.month}`)
    ]);

    $('#tally-income').textContent = fmt(summary.income);
    $('#tally-expense').textContent = fmt(summary.expense);
    const balEl = $('#tally-balance');
    balEl.textContent = fmt(summary.balance);
    balEl.classList.toggle('credit', summary.balance >= 0);
    balEl.classList.toggle('debit', summary.balance < 0);

    $('#sum-active-loans').textContent = loanSummary.activeLoans;
    $('#sum-principal').textContent = fmt(loanSummary.totalPrincipal);
    $('#sum-interest').textContent = fmt(loanSummary.totalInterest);
    $('#sum-total').textContent = fmt(loanSummary.totalOutstanding);

    renderCategoryBreakdown(summary.byCategory);
    renderTransactionRows($('#recent-transactions'), recent.slice(0, 8));
  }

  function renderCategoryBreakdown(rows) {
    const box = $('#category-breakdown');
    if (!rows.length) { box.innerHTML = '<p class="empty-note">Nothing recorded yet this month.</p>'; return; }
    const max = Math.max(...rows.map(r => r.total));
    box.innerHTML = rows.slice(0, 6).map(r => `
      <div class="cat-row">
        <div class="cat-row-top">
          <span class="cat-name">${escapeHtml(r.category)}</span>
          <span class="mono">${fmt(r.total)}</span>
        </div>
        <div class="cat-bar-track"><div class="cat-bar-fill ${r.type}" style="width:${Math.max(4, (r.total / max) * 100)}%"></div></div>
      </div>
    `).join('');
  }

  function renderTransactionRows(container, rows) {
    if (!rows.length) { container.innerHTML = '<p class="empty-note">Nothing recorded yet.</p>'; return; }
    container.innerHTML = rows.map(t => `
      <div class="ledger-row" data-id="${t.id}">
        <span class="row-date">${formatDate(t.txn_date)}</span>
        <span class="row-main">
          <span class="row-category">${escapeHtml(t.category)}</span>
          ${t.note ? `<div class="row-note">${escapeHtml(t.note)}</div>` : ''}
        </span>
        <span class="row-amount ${t.type === 'income' ? 'credit' : 'debit'}">${fmt(t.amount)}</span>
      </div>
    `).join('');
    $$('.ledger-row', container).forEach(row => {
      row.addEventListener('click', () => openTxnModal(rows.find(r => r.id == row.dataset.id)));
    });
  }

  $('#month-prev').addEventListener('click', () => { state.month = shiftMonth(state.month, -1); loadDashboard(); });
  $('#month-next').addEventListener('click', () => { state.month = shiftMonth(state.month, 1); loadDashboard(); });
  function shiftMonth(m, delta) {
    const [y, mo] = m.split('-').map(Number);
    const d = new Date(y, mo - 1 + delta, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }

  // ---------------- Transactions view ----------------
  async function loadTransactions() {
    const monthInput = $('#txn-month-filter');
    if (!monthInput.value) monthInput.value = state.month;
    const params = new URLSearchParams();
    if (monthInput.value) params.set('month', monthInput.value);
    if (state.txnFilter.type) params.set('type', state.txnFilter.type);
    const rows = await api(`/api/transactions?${params.toString()}`);
    renderTransactionRows($('#txn-list'), rows);
  }
  $('#txn-month-filter').addEventListener('change', loadTransactions);
  $('#txn-type-filter').addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    $$('.seg-btn', e.currentTarget).forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    state.txnFilter.type = btn.dataset.type;
    loadTransactions();
  });

  // ---------------- Transaction modal ----------------
  let currentTxnType = 'expense';
  function openTxnModal(txn) {
    $('#txn-form-error').classList.add('hidden');
    $('#txn-form').reset();
    currentTxnType = txn ? txn.type : 'expense';
    setTxnTypeUI(currentTxnType);
    if (txn) {
      $('#txn-modal-title').textContent = 'Edit entry';
      $('#txn-id').value = txn.id;
      $('#txn-amount').value = txn.amount;
      populateCategorySelect(txn.type);
      $('#txn-category').value = txn.category;
      $('#txn-date').value = txn.txn_date;
      $('#txn-note').value = txn.note || '';
      $('#txn-delete-btn').hidden = false;
    } else {
      $('#txn-modal-title').textContent = 'New entry';
      $('#txn-id').value = '';
      $('#txn-date').value = todayStr();
      populateCategorySelect(currentTxnType);
      $('#txn-delete-btn').hidden = true;
    }
    $('#txn-modal').classList.remove('hidden');
  }
  function setTxnTypeUI(type) {
    currentTxnType = type;
    $$('#txn-form-type .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.type === type));
    populateCategorySelect(type);
  }
  $('#txn-form-type').addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    setTxnTypeUI(btn.dataset.type);
  });
  $('#open-add-txn').addEventListener('click', () => openTxnModal(null));

  $('#txn-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = $('#txn-id').value;
    const payload = {
      type: currentTxnType,
      category: $('#txn-category').value,
      amount: parseFloat($('#txn-amount').value),
      txn_date: $('#txn-date').value,
      note: $('#txn-note').value.trim()
    };
    try {
      if (id) await api(`/api/transactions/${id}`, { method: 'PUT', body: payload });
      else await api('/api/transactions', { method: 'POST', body: payload });
      closeModals();
      toast('Entry saved');
      if (state.view === 'dashboard') loadDashboard(); else loadTransactions();
    } catch (err) {
      $('#txn-form-error').textContent = err.message;
      $('#txn-form-error').classList.remove('hidden');
    }
  });
  $('#txn-delete-btn').addEventListener('click', async () => {
    const id = $('#txn-id').value;
    if (!id) return;
    if (!confirm('Delete this entry?')) return;
    await api(`/api/transactions/${id}`, { method: 'DELETE' });
    closeModals();
    toast('Entry deleted');
    if (state.view === 'dashboard') loadDashboard(); else loadTransactions();
  });

  // ---------------- Loans view ----------------
  async function loadLoans() {
    const loans = await api('/api/loans');
    const box = $('#loans-list');
    if (!loans.length) { box.innerHTML = '<p class="empty-note">No loans recorded yet.</p>'; return; }
    box.innerHTML = loans.map(l => `
      <div class="loan-card ${l.status === 'closed' ? 'closed' : ''}" data-id="${l.id}">
        <div class="loan-card-top">
          <div>
            <p class="loan-borrower">${escapeHtml(l.borrower)}</p>
            <p class="loan-meta">Lent ${formatDate(l.start_date)} · ${l.annual_rate}% p.a. simple interest</p>
          </div>
          <span class="loan-status-pill ${l.status === 'closed' ? 'closed' : ''}">${l.status === 'closed' ? 'Settled' : 'Active'}</span>
        </div>
        <div class="loan-figures">
          <div><p class="loan-figure-label">Principal left</p><p class="loan-figure-value">${fmt(l.calc.outstandingPrincipal)}</p></div>
          <div><p class="loan-figure-label">Interest accrued</p><p class="loan-figure-value brass">${fmt(l.calc.accruedInterest)}</p></div>
          <div><p class="loan-figure-label">Total owed</p><p class="loan-figure-value total">${fmt(l.calc.totalOutstanding)}</p></div>
        </div>
      </div>
    `).join('');
    $$('.loan-card', box).forEach(card => {
      card.addEventListener('click', () => openLoanDetail(loans.find(l => l.id == card.dataset.id)));
    });
  }

  $('#open-add-loan').addEventListener('click', () => {
    $('#loan-form').reset();
    $('#loan-date').value = todayStr();
    $('#loan-form-error').classList.add('hidden');
    $('#loan-modal').classList.remove('hidden');
  });

  $('#loan-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const payload = {
      borrower: $('#loan-borrower').value.trim(),
      principal: parseFloat($('#loan-principal').value),
      annual_rate: parseFloat($('#loan-rate').value || 0),
      start_date: $('#loan-date').value,
      notes: $('#loan-notes').value.trim()
    };
    try {
      await api('/api/loans', { method: 'POST', body: payload });
      closeModals();
      toast('Loan recorded');
      loadLoans();
    } catch (err) {
      $('#loan-form-error').textContent = err.message;
      $('#loan-form-error').classList.remove('hidden');
    }
  });

  async function openLoanDetail(loan) {
    $('#loan-detail-title').textContent = loan.borrower;
    const c = loan.calc;
    const body = $('#loan-detail-body');
    body.innerHTML = `
      <div class="loan-detail-stats">
        <div class="stat-box"><p class="stat-label">Principal (original)</p><p class="stat-value">${fmt(loan.principal)}</p></div>
        <div class="stat-box"><p class="stat-label">Rate</p><p class="stat-value">${loan.annual_rate}% p.a.</p></div>
        <div class="stat-box"><p class="stat-label">Principal left</p><p class="stat-value">${fmt(c.outstandingPrincipal)}</p></div>
        <div class="stat-box"><p class="stat-label">Interest accrued</p><p class="stat-value">${fmt(c.accruedInterest)}</p></div>
        <div class="stat-box"><p class="stat-label">Days active</p><p class="stat-value">${c.daysActive}</p></div>
        <div class="stat-box"><p class="stat-label">Total owed today</p><p class="stat-value">${fmt(c.totalOutstanding)}</p></div>
      </div>
      ${loan.notes ? `<p class="field-hint" style="margin-bottom:16px;">${escapeHtml(loan.notes)}</p>` : ''}
      ${loan.status === 'active' ? `
      <form id="repay-form" class="repay-form">
        <div class="field"><label>Amount received</label><input type="number" step="0.01" min="0.01" id="repay-amount" required></div>
        <div class="field"><label>Date</label><input type="date" id="repay-date" value="${todayStr()}" required></div>
        <button type="submit" class="btn btn-primary">Log payment</button>
      </form>` : '<p class="empty-note">This loan has been fully settled.</p>'}
      <p class="repay-history-title">Repayment history</p>
      <div id="repay-history">
        ${loan.repayments.length ? loan.repayments.map(r => `
          <div class="repay-row">
            <span class="r-date">${formatDate(r.repay_date)}</span>
            <span class="mono">${fmt(r.amount)}</span>
          </div>
        `).join('') : '<p class="empty-note">No repayments logged yet.</p>'}
      </div>
    `;
    const repayForm = $('#repay-form');
    if (repayForm) {
      repayForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        try {
          await api(`/api/loans/${loan.id}/repayments`, {
            method: 'POST',
            body: { amount: parseFloat($('#repay-amount').value), repay_date: $('#repay-date').value }
          });
          toast('Payment logged');
          closeModals();
          loadLoans();
        } catch (err) { toast(err.message); }
      });
    }
    $('#loan-detail-modal').classList.remove('hidden');
  }

  // ---------------- Account & people ----------------
  async function loadAccount() {
    $('#account-username').textContent = state.me ? state.me.username : '';
    if (state.me && state.me.isAdmin && !state.me.mustChangePassword) loadUsers();
  }

  $('#pw-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = $('#pw-error');
    errBox.classList.add('hidden');
    const next = $('#pw-new').value;
    if (next !== $('#pw-confirm').value) {
      errBox.textContent = 'The two new passwords do not match';
      errBox.classList.remove('hidden');
      return;
    }
    try {
      await api('/api/me/password', { method: 'POST', body: { current: $('#pw-current').value, next } });
      $('#pw-form').reset();
      const wasLocked = state.me && state.me.mustChangePassword;
      state.me = await api('/api/me');
      $('#must-change-banner').classList.add('hidden');
      $('#pw-current-label').textContent = 'Current password';
      $('#app').classList.remove('locked');
      toast('Password changed');
      if (wasLocked) { await loadCategories(); setView('dashboard'); }
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    }
  });

  async function loadUsers() {
    const users = await api('/api/admin/users');
    const box = $('#users-list');
    box.innerHTML = users.map(u => {
      const isMe = state.me && u.username.toLowerCase() === state.me.username.toLowerCase();
      const tags = [
        u.is_admin ? '<span class="tag">Admin</span>' : '',
        u.disabled ? '<span class="tag tag-off">Disabled</span>' : '',
        u.must_change_password ? '<span class="tag tag-wait">Temp password</span>' : ''
      ].join('');
      const actions = isMe ? '<span class="field-hint">That\'s you</span>' : `
        <button class="btn-link" data-act="reset" data-id="${u.id}" data-name="${escapeHtml(u.username)}">Reset password</button>
        <button class="btn-link ${u.disabled ? '' : 'danger'}" data-act="${u.disabled ? 'enable' : 'disable'}" data-id="${u.id}" data-name="${escapeHtml(u.username)}">${u.disabled ? 'Enable' : 'Disable'}</button>`;
      return `
      <div class="user-row ${u.disabled ? 'is-disabled' : ''}">
        <div class="user-main">
          <span class="user-name">${escapeHtml(u.username)}</span> ${tags}
          <div class="user-meta">${u.entries} entries · ${u.loans} loans</div>
        </div>
        <div class="user-actions">${actions}</div>
      </div>`;
    }).join('');
  }

  function showTempPassword(username, pw, title) {
    $('#temp-title').textContent = title;
    $('#temp-user').textContent = username;
    $('#temp-pw').textContent = pw;
    $('#temp-modal').classList.remove('hidden');
  }

  $('#newuser-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = $('#newuser-error');
    errBox.classList.add('hidden');
    try {
      const r = await api('/api/admin/users', { method: 'POST', body: { username: $('#newuser-name').value.trim() } });
      $('#newuser-name').value = '';
      showTempPassword(r.username, r.tempPassword, 'Account created');
      loadUsers();
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    }
  });

  $('#users-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const { act, id, name } = btn.dataset;
    try {
      if (act === 'reset') {
        if (!confirm(`Reset ${name}'s password? They will be signed out everywhere.`)) return;
        const r = await api(`/api/admin/users/${id}/reset`, { method: 'POST' });
        showTempPassword(r.username, r.tempPassword, 'Password reset');
      } else {
        const disable = act === 'disable';
        if (disable && !confirm(`Disable ${name}? They will be signed out and unable to log in. Their data is kept.`)) return;
        await api(`/api/admin/users/${id}/disabled`, { method: 'POST', body: { disabled: disable } });
        toast(disable ? `${name} disabled` : `${name} enabled`);
      }
      loadUsers();
    } catch (err) { toast(err.message); }
  });

  $('#temp-copy').addEventListener('click', async () => {
    try { await navigator.clipboard.writeText($('#temp-pw').textContent); toast('Copied'); }
    catch (e) { toast('Select the password and copy it manually'); }
  });

  // ---------------- Modal helpers ----------------
  function closeModals() {
    $$('.modal-backdrop').forEach(m => m.classList.add('hidden'));
  }
  $$('.modal-backdrop').forEach(backdrop => {
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeModals(); });
    $$('[data-close]', backdrop).forEach(btn => btn.addEventListener('click', closeModals));
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModals(); });

  // ---------------- Utils ----------------
  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function formatDate(iso) {
    const d = new Date(iso + 'T00:00:00');
    return d.toLocaleDateString('en-US', { day: '2-digit', month: 'short', year: 'numeric' });
  }

  // ---------------- Service worker ----------------
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
  }

  checkAuth();
})();
