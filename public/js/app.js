(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const CURRENCY = 'Rs';
  const fmt = (n) => {
    const v = Number(n || 0);
    return `${v < 0 ? '−' : ''}${CURRENCY} ${Math.abs(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  };
  // Local calendar date (toISOString would give yesterday's date early in the morning in Sri Lanka/India)
  const todayStr = () => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };

  let state = {
    view: 'dashboard',
    month: todayStr().slice(0, 7),
    me: null,
    categories: [],
    txnFilter: { type: '' },
    txnRows: []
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

  const VIEW_TITLES = { dashboard: 'Overview', transactions: 'Entries', loans: 'Lent out', account: 'Account' };
  const setTitle = (page) => { document.title = `${page} | ${window.BRAND.name}`; };

  function showLogin() {
    setTitle('Log in');
    closeModals();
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
  $('#account-logout').addEventListener('click', logout);

  // ---------------- Navigation ----------------
  function setView(view) {
    state.view = view;
    setTitle(VIEW_TITLES[view]);
    $$('.view').forEach(v => v.classList.add('hidden'));
    $(`#view-${view}`).classList.remove('hidden');
    $$('.nav-tab, .bnav-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.view === view);
      if (b.dataset.view === view) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    window.scrollTo(0, 0);
    if (view === 'dashboard') loadDashboard();
    if (view === 'transactions') loadTransactions();
    if (view === 'loans') loadLoans();
    if (view === 'account') loadAccount();
  }
  $$('.nav-tab, .bnav-btn').forEach(btn => btn.addEventListener('click', () => setView(btn.dataset.view)));
  $$('[data-go]').forEach(btn => btn.addEventListener('click', () => setView(btn.dataset.go)));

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
    const month = state.month;
    $('#dash-month-label').textContent = monthLabel(month);

    const [summary, loanSummary, rows] = await Promise.all([
      api(`/api/summary?month=${month}`),
      api('/api/loans/summary'),
      api(`/api/transactions?month=${month}`)
    ]);
    if (month !== state.month) return; // the user has already moved to another month

    const balance = fmt(summary.balance);
    $('#balance-label').textContent = summary.balance < 0 ? 'Overspent by' : 'Left over';
    $('#tally-balance').textContent = balance.replace('−', '');
    $('#tally-balance').style.setProperty('--chars', balance.replace('−', '').length);
    $('#tally-income').textContent = fmt(summary.income);
    $('#tally-expense').textContent = fmt(summary.expense);

    const n = loanSummary.activeLoans;
    $('#sum-active-loans').textContent = `${n} active ${n === 1 ? 'loan' : 'loans'}`;
    $('#sum-principal').textContent = fmt(loanSummary.totalPrincipal);
    $('#sum-interest').textContent = fmt(loanSummary.totalInterest);
    $('#sum-total').textContent = fmt(loanSummary.totalOutstanding);
    $('#split-principal').style.flex = `${loanSummary.totalPrincipal} 0 0`;
    $('#split-interest').style.flex = `${loanSummary.totalInterest} 0 0`;

    const income = summary.byCategory.filter(r => r.type === 'income');
    renderBreakdown($('#category-breakdown'), summary.byCategory.filter(r => r.type === 'expense'), 'No spending recorded this month.');
    renderBreakdown($('#income-breakdown'), income, '');
    $('#income-block').classList.toggle('hidden', !income.length);

    renderEntries($('#recent-transactions'), rows.slice(0, 10), true);
    flow = buildFlow(month, rows);
    drawFlow();
  }

  function renderBreakdown(box, rows, emptyText) {
    if (!rows.length) { box.innerHTML = `<p class="empty">${emptyText}</p>`; return; }
    const max = Math.max(...rows.map(r => r.total));
    const sum = rows.reduce((s, r) => s + r.total, 0);
    box.innerHTML = rows.map(r => `
      <div class="cat-row">
        <div class="cat-top">
          <span>${escapeHtml(r.category)}</span>
          <span>${fmt(r.total)}<small>${Math.round((r.total / sum) * 100)}%</small></span>
        </div>
        <div class="cat-bar ${r.type}" style="width:${(r.total / max) * 100}%"></div>
      </div>
    `).join('');
  }

  // ---------------- Running total chart ----------------
  let flow = null;

  // Cumulative money in/out for each day, up to today (or the last entry) in the current month.
  function buildFlow(month, rows) {
    const [y, m] = month.split('-').map(Number);
    const days = new Date(y, m, 0).getDate();
    const lastEntry = rows.reduce((d, r) => Math.max(d, Number(r.txn_date.slice(8, 10))), 0);
    const today = todayStr();
    let end = days;
    if (month === today.slice(0, 7)) end = Math.max(Number(today.slice(8)), lastEntry);
    else if (month > today.slice(0, 7)) end = lastEntry;
    const points = [{ day: 0, in: 0, out: 0 }];
    for (let day = 1; day <= end; day++) {
      const p = { ...points[day - 1], day };
      rows.forEach(r => { if (Number(r.txn_date.slice(8, 10)) === day) p[r.type === 'income' ? 'in' : 'out'] += r.amount; });
      points.push(p);
    }
    return { month, days, points, empty: !rows.length };
  }

  function niceMax(v) {
    const pow = 10 ** Math.floor(Math.log10(v));
    return [1, 2, 3, 4, 5, 6, 8, 10].find(s => s * pow >= v) * pow;
  }
  const compact = (v) => v >= 1e7 ? `${+(v / 1e7).toFixed(2)}Cr` : v >= 1e5 ? `${+(v / 1e5).toFixed(2)}L` : v >= 1e3 ? `${+(v / 1e3).toFixed(2)}k` : String(+v.toFixed(2));

  function drawFlow() {
    const box = $('#flow-chart');
    if (!flow) return;
    if (flow.empty) { box.innerHTML = '<p class="empty">Add an entry and this month\'s running total appears here.</p>'; return; }
    const W = box.clientWidth, H = box.clientHeight;
    if (!W || !H) return;
    const L = 46, R = 10, T = 12, B = 30;
    const pts = flow.points, last = pts[pts.length - 1];
    const top = niceMax(Math.max(last.in, last.out));
    const lead = Number(String(top / 10 ** Math.floor(Math.log10(top))).slice(0, 1));
    const parts = { 3: 3, 5: 5, 6: 3 }[lead] || 4; // keeps the axis labels on round numbers
    const ticks = Array.from({ length: parts + 1 }, (_, i) => i / parts);
    const x = (d) => L + (d / flow.days) * (W - L - R);
    const y = (v) => H - B - (v / top) * (H - T - B);
    const steps = (k) => pts.map((p, i) => i ? `H${x(p.day)}V${y(p[k])}` : `M${x(0)} ${y(0)}`).join('');
    const mon = monthLabel(flow.month).slice(0, 3);
    box.innerHTML = `
      <svg tabindex="0" role="img" aria-label="Running total by day. Money in reaches ${fmt(last.in)}, money out reaches ${fmt(last.out)}. Use the left and right arrow keys to read each day.">
        ${ticks.map(f => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(top * f)}" y2="${y(top * f)}"/><text x="${L - 8}" y="${y(top * f) + 4}" text-anchor="end">${compact(top * f)}</text>`).join('')}
        ${[1, 8, 15, 22, 29].filter(d => d <= flow.days).map(d => `<text x="${x(d)}" y="${H - 8}" text-anchor="${d === 29 ? 'end' : 'middle'}">${d === 1 ? `${mon} 1` : d}</text>`).join('')}
        <path class="line in" d="${steps('in')}"/><path class="line out" d="${steps('out')}"/>
        <g class="hover" visibility="hidden"><line class="cross" y1="${T}" y2="${H - B}"/><circle class="dot in" r="5"/><circle class="dot out" r="5"/></g>
      </svg>
      <div class="chart-tip hidden"></div>`;

    const svg = $('svg', box), g = $('.hover', box), tip = $('.chart-tip', box);
    let day = last.day;
    const show = (d) => {
      day = Math.min(last.day, Math.max(1, d));
      const p = pts[day], px = x(day);
      g.setAttribute('visibility', 'visible');
      $('.cross', g).setAttribute('x1', px); $('.cross', g).setAttribute('x2', px);
      ['in', 'out'].forEach(k => { const c = $(`.dot.${k}`, g); c.setAttribute('cx', px); c.setAttribute('cy', y(p[k])); });
      tip.innerHTML = `${mon} ${day}<br><span class="key in"></span><strong>${fmt(p.in)}</strong> in<br><span class="key out"></span><strong>${fmt(p.out)}</strong> out`;
      tip.classList.remove('hidden');
      const w = tip.offsetWidth;
      tip.style.left = `${Math.max(0, px + 14 + w > W ? px - 14 - w : px + 14)}px`;
    };
    const hide = () => { g.setAttribute('visibility', 'hidden'); tip.classList.add('hidden'); };
    const fromPointer = (e) => show(Math.round(((e.clientX - svg.getBoundingClientRect().left - L) / (W - L - R)) * flow.days));
    svg.addEventListener('pointermove', fromPointer);
    svg.addEventListener('pointerdown', fromPointer);
    svg.addEventListener('pointerleave', hide);
    svg.addEventListener('focus', () => { if (svg.matches(':focus-visible')) show(day); });
    svg.addEventListener('blur', hide);
    svg.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      show(day + (e.key === 'ArrowRight' ? 1 : -1));
    });
  }
  const flowResize = new ResizeObserver(drawFlow);
  flowResize.observe($('#flow-chart'));

  // ---------------- Entry rows ----------------
  function entryRow(t, showDate) {
    const sub = [showDate ? formatDate(t.txn_date) : '', t.note ? escapeHtml(t.note) : ''].filter(Boolean).join(' · ');
    return `
      <button class="entry" data-id="${t.id}">
        <span><span class="entry-title">${escapeHtml(t.category)}</span>${sub ? `<span class="entry-sub">${sub}</span>` : ''}</span>
        <span class="entry-amount ${t.type}">${fmt(t.amount)}</span>
      </button>`;
  }
  function bindEntries(container, rows) {
    $$('.entry', container).forEach(el => el.addEventListener('click', () => openTxnModal(rows.find(r => r.id == el.dataset.id))));
  }
  function renderEntries(container, rows, showDate) {
    container.innerHTML = rows.length ? rows.map(t => entryRow(t, showDate)).join('') : '<p class="empty">Nothing recorded this month.</p>';
    bindEntries(container, rows);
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
    state.txnRows = await api(`/api/transactions?${params.toString()}`);
    renderTxnList();
  }

  function renderTxnList() {
    const q = $('#txn-search').value.trim().toLowerCase();
    const rows = state.txnRows.filter(t => !q || `${t.category} ${t.note || ''}`.toLowerCase().includes(q));
    const box = $('#txn-list'), totals = $('#txn-totals');
    if (!rows.length) {
      totals.innerHTML = '';
      box.innerHTML = `<p class="empty">${state.txnRows.length ? 'No entries match your search.' : 'No entries here yet. Use New entry to add one.'}</p>`;
      return;
    }
    const sum = (type) => rows.filter(t => t.type === type).reduce((s, t) => s + t.amount, 0);
    totals.innerHTML = `
      <span>${rows.length} ${rows.length === 1 ? 'entry' : 'entries'}</span>
      ${state.txnFilter.type !== 'expense' ? `<span>In <strong>${fmt(sum('income'))}</strong></span>` : ''}
      ${state.txnFilter.type !== 'income' ? `<span>Out <strong>${fmt(sum('expense'))}</strong></span>` : ''}`;

    const days = new Map();
    rows.forEach(t => days.set(t.txn_date, [...(days.get(t.txn_date) || []), t]));
    box.innerHTML = [...days].map(([date, list]) => {
      const weekday = new Date(date + 'T00:00:00').toLocaleDateString('en-US', { weekday: 'long' });
      return `<div class="day"><h2>${formatDate(date)}<span>${weekday}</span></h2><div>${list.map(t => entryRow(t, false)).join('')}</div></div>`;
    }).join('');
    bindEntries(box, rows);
  }
  $('#txn-search').addEventListener('input', renderTxnList);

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
    openModal('#txn-modal', '#txn-amount');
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
  $$('[data-add-txn]').forEach(btn => btn.addEventListener('click', () => openTxnModal(null)));

  // Entries can be added from any page, so only reload the lists that show them.
  function refreshEntries() {
    if (state.view === 'dashboard') loadDashboard();
    if (state.view === 'transactions') loadTransactions();
  }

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
      refreshEntries();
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
    refreshEntries();
  });

  // ---------------- Loans view ----------------
  async function loadLoans() {
    const loans = await api('/api/loans');
    const box = $('#loans-list');
    if (!loans.length) { box.innerHTML = '<p class="empty">No loans yet. Use New loan to record money you lend.</p>'; return; }
    box.innerHTML = loans.map(l => {
      const closed = l.status === 'closed';
      const paid = Math.min(100, Math.round((l.calc.totalPrincipalPaid / l.principal) * 100));
      return `
      <button class="loan-card ${closed ? 'closed' : ''}" data-id="${l.id}">
        <span class="loan-top"><span>${escapeHtml(l.borrower)}</span>${closed ? '<span class="pill">Settled</span>' : ''}</span>
        <span class="loan-meta">Lent ${formatDate(l.start_date)}, ${l.annual_rate ? `${l.annual_rate}% a year` : 'interest-free'}</span>
        <span class="loan-owed">${fmt(closed ? l.principal : l.calc.totalOutstanding)}</span>
        <span class="loan-meta">${closed ? 'lent and fully repaid' : l.calc.accruedInterest ? `owed today, including ${fmt(l.calc.accruedInterest)} interest` : 'owed today'}</span>
        <span class="progress"><i style="width:${closed ? 100 : paid}%"></i></span>
        <span class="loan-meta">${closed ? 100 : paid}% of ${fmt(l.principal)} principal repaid</span>
      </button>`;
    }).join('');
    $$('.loan-card', box).forEach(card => {
      card.addEventListener('click', () => openLoanDetail(loans.find(l => l.id == card.dataset.id)));
    });
  }

  $('#open-add-loan').addEventListener('click', () => {
    $('#loan-form').reset();
    $('#loan-date').value = todayStr();
    $('#loan-form-error').classList.add('hidden');
    openModal('#loan-modal', '#loan-borrower');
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
      <div class="detail-owed">Owed today<strong>${fmt(c.totalOutstanding)}</strong></div>
      <dl class="stats">
        <div><dt>Principal left</dt><dd>${fmt(c.outstandingPrincipal)}</dd></div>
        <div><dt>Interest accrued</dt><dd>${fmt(c.accruedInterest)}</dd></div>
        <div><dt>Originally lent</dt><dd>${fmt(loan.principal)}</dd></div>
        <div><dt>Interest rate</dt><dd>${loan.annual_rate}% a year</dd></div>
        <div><dt>Date lent</dt><dd>${formatDate(loan.start_date)}</dd></div>
        <div><dt>Days since</dt><dd>${c.daysActive}</dd></div>
      </dl>
      ${loan.notes ? `<p class="hint detail-note">${escapeHtml(loan.notes)}</p>` : ''}
      ${loan.status === 'active' ? `
      <h3>Log a payment</h3>
      <form id="repay-form" class="form repay-form">
        <div class="field-pair">
          <div><label for="repay-amount">Amount (Rs)</label><input type="number" inputmode="decimal" step="0.01" min="0.01" id="repay-amount" required></div>
          <div><label for="repay-date">Date</label><input type="date" id="repay-date" value="${todayStr()}" required></div>
        </div>
        <button type="submit" class="btn btn-primary">Log payment</button>
      </form>` : ''}
      <h3>Payments received</h3>
      ${loan.repayments.length ? loan.repayments.map(r => `
        <div class="repay-row"><span>${formatDate(r.repay_date)}</span><span>${fmt(r.amount)}</span></div>
      `).join('') : '<p class="empty">None yet.</p>'}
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
    openModal('#loan-detail-modal', '[data-close]');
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
        u.is_admin ? '<span class="pill">Admin</span>' : '',
        u.disabled ? '<span class="pill">Disabled</span>' : '',
        u.must_change_password ? '<span class="pill">Temp password</span>' : ''
      ].join('');
      const actions = isMe ? '<span class="hint">That\'s you</span>' : `
        <button class="btn-link" data-act="reset" data-id="${u.id}" data-name="${escapeHtml(u.username)}">Reset password</button>
        <button class="btn-link ${u.disabled ? '' : 'danger'}" data-act="${u.disabled ? 'enable' : 'disable'}" data-id="${u.id}" data-name="${escapeHtml(u.username)}">${u.disabled ? 'Enable' : 'Disable'}</button>`;
      return `
      <div class="user-row ${u.disabled ? 'is-disabled' : ''}">
        <div>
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
    openModal('#temp-modal', '#temp-copy');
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
  let returnFocus = null;
  function openModal(sel, focusSel) {
    returnFocus = document.activeElement;
    document.body.style.overflow = 'hidden';
    $(sel).classList.remove('hidden');
    $(focusSel, $(sel)).focus();
  }
  function closeModals() {
    if (!$('.modal-backdrop:not(.hidden)')) return;
    $$('.modal-backdrop').forEach(m => m.classList.add('hidden'));
    document.body.style.overflow = '';
    if (returnFocus && returnFocus.isConnected) returnFocus.focus();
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
