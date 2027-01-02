(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const Icons = window.Icons;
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
    txnRows: [],
    accounts: []
  };

  // ---------------- API helper ----------------
  async function api(path, opts = {}) {
    const res = await fetch(path, {
      headers: { 'Content-Type': opts.raw ? opts.raw.type : 'application/json' },
      credentials: 'same-origin',
      ...opts,
      body: opts.raw || (opts.body ? JSON.stringify(opts.body) : undefined)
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

  function toast(msg, ms = 2600) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.add('hidden'), ms);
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

  const VIEW_TITLES = { dashboard: 'Overview', transactions: 'Entries', plan: 'Plan', loans: 'Loans', reports: 'Reports', account: 'Account' };
  const setTitle = (page) => { document.title = `${page} | ${window.BRAND.name}`; };

  function showLogin() {
    setTitle('Log in');
    closeModals();
    state.me = null;
    $('#app').classList.remove('locked');
    document.body.classList.remove('demo');
    window.scrollTo(0, 0);
    $('#login-screen').classList.remove('hidden');
    $('#app').classList.add('hidden');
  }

  async function showApp() {
    $('#login-screen').classList.add('hidden');
    $('#app').classList.remove('hidden');
    $('#account-username').textContent = state.me.email || state.me.username;
    document.body.classList.toggle('demo', isDemo());
    $$('#admin-panel, #requests-panel').forEach(p => p.classList.toggle('hidden', !state.me.isAdmin || state.me.mustChangePassword));
    if (state.me.mustChangePassword) { lockToAccount(); return; }
    $('#app').classList.remove('locked');
    await loadLists();
    // A tapped reminder opens the app at ?view=loans
    const wanted = new URLSearchParams(location.search).get('view');
    if (wanted) history.replaceState(null, '', '/');
    setView(Object.hasOwn(VIEW_TITLES, wanted) ? wanted : 'dashboard');
  }

  // The public demo: everything can be opened, nothing can be changed (the server refuses it too)
  const isDemo = () => !!(state.me && state.me.isDemo);
  const demoOnly = () => { if (isDemo()) toast('This demo is read-only. Request access to use it with your own records.', 4000); return isDemo(); };
  async function startSession() { state.me = await api('/api/me'); await showApp(); }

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
      window.App.clearNotice();
      startSession();
    } catch (err) {
      errBox.textContent = err.message || 'Login failed';
      errBox.classList.remove('hidden');
    }
  });

  async function logout() {
    try { await window.App.stopReminders(); } catch (e) { /* offline or not subscribed */ }
    try { await api('/api/logout', { method: 'POST' }); } catch (e) { /* already signed out */ }
    showLogin();
  }
  $('#logout-btn').addEventListener('click', logout);

  // ---------------- Navigation ----------------
  function setView(view) {
    if (view === 'account' && isDemo()) view = 'dashboard'; // the demo has no Account page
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
    if (view === 'account') loadAccount();
    if (window.App.views[view]) window.App.views[view]();
  }
  $$('.nav-tab, .bnav-btn').forEach(btn => btn.addEventListener('click', () => setView(btn.dataset.view)));
  $$('[data-go]').forEach(btn => btn.addEventListener('click', () => setView(btn.dataset.go)));

  // ---------------- Categories and accounts ----------------
  async function loadLists() {
    [state.categories, state.accounts] = await Promise.all([api('/api/categories'), api('/api/accounts')]);
  }
  async function loadCategories() {
    state.categories = await api('/api/categories');
  }
  function populateCategorySelect(type) {
    const sel = $('#txn-category');
    sel.innerHTML = '';
    state.categories.filter(c => c.type === type).forEach(c => {
      const opt = document.createElement('option');
      opt.value = c.name; opt.textContent = `${Icons.category(c.name, type)[0]} ${c.name}`;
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

    const previous = shiftMonth(month, -1);
    const [summary, loanSummary, rows, alerts, before, accounts] = await Promise.all([
      api(`/api/summary?month=${month}`),
      api('/api/loans/summary'),
      api(`/api/transactions?month=${month}`),
      api('/api/alerts'),
      api(`/api/transactions?month=${previous}`),
      api('/api/accounts')
    ]);
    if (month !== state.month) return; // the user has already moved to another month

    state.accounts = accounts;
    greet();
    renderAlerts(alerts);
    renderComparison(month, previous, summary, before);
    renderInsights(month, summary, rows, accounts);
    const balance = fmt(summary.balance);
    $('#balance-label').textContent = summary.balance < 0 ? 'Overspent by' : 'Left over';
    $('#tally-balance').textContent = balance.replace('−', '');
    $('#tally-balance').style.setProperty('--chars', balance.replace('−', '').length);
    $('#tally-income').textContent = fmt(summary.income);
    $('#tally-expense').textContent = fmt(summary.expense);

    const n = loanSummary.activeLoans;
    $('#sum-active-loans').textContent = `${n} active ${n === 1 ? 'loan' : 'loans'}`;
    $('#owe-line').classList.toggle('hidden', !loanSummary.borrowedLoans);
    $('#sum-borrowed').textContent = fmt(loanSummary.totalBorrowed);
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

  function greet() {
    const hour = new Date().getHours();
    const [text, emoji] = hour < 5 || hour >= 21 ? ['Good evening', '🌙'] : hour < 12 ? ['Good morning', '☀️'] : hour < 17 ? ['Good afternoon', '👋'] : ['Good evening', '🌆'];
    $('#greeting').textContent = `${text}, ${state.me ? state.me.username : ''}`;
    $('#greeting-emoji').textContent = emoji;
  }

  // Money in and out against the month before. The current month is compared up to the same day only.
  function renderComparison(month, previous, summary, before) {
    const today = todayStr();
    const running = month === today.slice(0, 7);
    const [y, m] = previous.split('-').map(Number);
    const lastDay = new Date(y, m, 0).getDate();
    const cut = running ? Math.min(Number(today.slice(8)), lastDay) : lastDay;
    const name = monthLabel(previous).slice(0, 3);
    ['income', 'expense'].forEach(type => {
      const was = before.filter(t => t.type === type && Number(t.txn_date.slice(8)) <= cut).reduce((s, t) => s + t.amount, 0);
      const pct = was ? Math.round(((summary[type] - was) / was) * 100) : 0;
      const when = cut < lastDay ? `by ${name} ${cut}` : `in ${name}`;
      $(`#versus-${type}`).textContent = !was || month > today.slice(0, 7) ? '' : pct ? `${pct > 0 ? '▲' : '▼'} ${Math.abs(pct)}% ${pct > 0 ? 'more' : 'less'} than ${when}` : `About the same as ${when}`;
    });
    const share = summary.income ? Math.round((summary.expense / summary.income) * 100) : 0;
    $('#spent-share').classList.toggle('hidden', !summary.income);
    $('#spent-fill').style.width = `${Math.min(100, share)}%`;
    $('#spent-text').textContent = `${share}% of your income spent`;
  }

  function renderInsights(month, summary, rows, accounts) {
    const today = todayStr();
    const [y, m] = month.split('-').map(Number);
    const days = month === today.slice(0, 7) ? Number(today.slice(8)) : new Date(y, m, 0).getDate();
    const top = summary.byCategory.find(r => r.type === 'expense'); // sorted, largest first
    const spending = rows.filter(t => t.type === 'expense');
    const kept = summary.income ? Math.round((summary.balance / summary.income) * 100) : 0;
    $('#insights').innerHTML = [
      Icons.stat(['🐷', 'pink'], 'Saved', summary.income ? `${Math.max(0, kept)}%` : '–', !summary.income ? 'No income yet' : kept < 0 ? 'Spent more than came in' : 'of your income'),
      Icons.stat(['📆', 'blue'], 'Spent per day', month > today.slice(0, 7) ? '–' : fmt(summary.expense / days), `average, ${spending.length} ${spending.length === 1 ? 'purchase' : 'purchases'}`),
      top ? Icons.stat(Icons.category(top.category, 'expense'), 'Most spent on', escapeHtml(top.category), fmt(top.total)) : Icons.stat(['✨', 'yellow'], 'Most spent on', '–', 'No spending yet'),
      accounts.length ? Icons.stat(['🏦', 'teal'], 'In your accounts', fmt(accounts.reduce((s, a) => s + a.balance, 0)), `${accounts.length} ${accounts.length === 1 ? 'account' : 'accounts'}, today`)
        : Icons.stat(['🧾', 'teal'], 'Entries', rows.length, 'this month')
    ].join('');
  }

  $$('[data-quick]').forEach(btn => btn.addEventListener('click', () => {
    if (btn.dataset.quick === 'loan') { setView('loans'); window.App.newLoan(); } else openTxnModal(null, btn.dataset.quick);
  }));

  // Late or upcoming loan payments and budgets that are nearly used up
  function renderAlerts(alerts) {
    $('#alerts').classList.toggle('hidden', !alerts.length);
    $('#alerts-list').innerHTML = alerts.map(a => {
      if (a.kind === 'request') return `<button class="entry alert h-blue" data-view="account">${Icons.tile(['📬', 'blue'])}<span><span class="entry-title">${a.count} access ${a.count === 1 ? 'request' : 'requests'} waiting</span><span class="entry-sub">Approve or decline on the Account page</span></span></button>`;
      if (a.kind === 'plan') {
        const left = Math.max(0, a.limit - a.used);
        return `<button class="entry alert h-${left ? 'yellow' : 'red'}" data-view="account">${Icons.tile(['💎', left ? 'yellow' : 'red'])}<span><span class="entry-title">${left ? `${left} ${left === 1 ? 'record' : 'records'} left on your ${a.name} plan` : `No records left on your ${a.name} plan`}</span><span class="entry-sub ${left ? '' : 'late'}">${left ? 'Upgrade when you need more' : 'Upgrade to add more'}</span></span><span class="plan-value">${a.used} of ${a.limit}</span></button>`;
      }
      const loan = a.kind === 'loan';
      const over = !loan && a.spent > a.amount;
      const title = loan ? (a.direction === 'borrowed' ? `Pay ${a.name}` : `${a.name} owes you`) : `${a.name} budget`;
      const sub = loan ? `${a.late ? 'Overdue since' : 'Due'} ${formatDate(a.date)}` : over ? `Over by ${fmt(a.spent - a.amount)}` : `${fmt(a.amount - a.spent)} left this month`;
      const hue = a.late || over ? 'red' : 'yellow';
      return `<button class="entry alert h-${hue}" data-view="${loan ? 'loans' : 'plan'}">${Icons.tile([loan ? (a.late ? '⏰' : '📅') : Icons.category(a.name, 'expense')[0], hue])}<span><span class="entry-title">${escapeHtml(title)}</span><span class="entry-sub ${a.late || over ? 'late' : ''}">${sub}</span></span><span class="plan-value">${fmt(loan ? a.amount : a.spent)}</span></button>`;
    }).join('');
  }
  $('#alerts-list').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (btn) setView(btn.dataset.view);
  });

  function renderBreakdown(box, rows, emptyText) {
    if (!rows.length) { box.innerHTML = Icons.empty('🍃', emptyText); return; }
    const max = Math.max(...rows.map(r => r.total));
    const sum = rows.reduce((s, r) => s + r.total, 0);
    box.innerHTML = rows.map(r => `
      <div class="cat-row">
        ${Icons.tile(Icons.category(r.category, r.type))}
        <div><div class="cat-top">
          <span>${escapeHtml(r.category)}</span>
          <span>${fmt(r.total)}<small>${Math.round((r.total / sum) * 100)}%</small></span>
        </div>
        <div class="cat-bar ${r.type}" style="width:${(r.total / max) * 100}%"></div></div>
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

  // Round top value and evenly spaced round labels for a chart axis
  function chartAxis(max) {
    const top = niceMax(max);
    const lead = Number(String(top / 10 ** Math.floor(Math.log10(top))).slice(0, 1));
    const parts = { 3: 3, 5: 5, 6: 3 }[lead] || 4;
    return { top, ticks: Array.from({ length: parts + 1 }, (_, i) => i / parts), compact };
  }

  function drawFlow() {
    const box = $('#flow-chart');
    if (!flow) return;
    if (flow.empty) { box.innerHTML = Icons.empty('🌱', 'Add an entry and this month\'s running total appears here.'); return; }
    const W = box.clientWidth, H = box.clientHeight;
    if (!W || !H) return;
    const L = 46, R = 10, T = 12, B = 30;
    const pts = flow.points, last = pts[pts.length - 1];
    const { top, ticks } = chartAxis(Math.max(last.in, last.out));
    const x = (d) => L + (d / flow.days) * (W - L - R);
    const y = (v) => H - B - (v / top) * (H - T - B);
    const steps = (k) => pts.map((p, i) => i ? `H${x(p.day)}V${y(p[k])}` : `M${x(0)} ${y(0)}`).join('');
    const mon = monthLabel(flow.month).slice(0, 3);
    box.innerHTML = `
      <svg tabindex="0" role="img" aria-label="Running total by day. Money in reaches ${fmt(last.in)}, money out reaches ${fmt(last.out)}. Use the left and right arrow keys to read each day.">
        ${ticks.map(f => `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(top * f)}" y2="${y(top * f)}"/><text x="${L - 8}" y="${y(top * f) + 4}" text-anchor="end">${compact(top * f)}</text>`).join('')}
        ${[1, 8, 15, 22, 29].filter(d => d <= flow.days).map(d => `<text x="${x(d)}" y="${H - 8}" text-anchor="${d === 29 ? 'end' : 'middle'}">${d === 1 ? `${mon} 1` : d}</text>`).join('')}
        ${['in', 'out'].map(k => `<path class="area ${k}" d="${steps(k)}V${y(0)}Z"/>`).join('')}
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
    const account = state.accounts.find(a => a.id === t.account_id);
    const sub = [showDate ? formatDate(t.txn_date) : '', t.note ? escapeHtml(t.note) : '', account ? escapeHtml(account.name) : '', t.has_receipt ? '📎 Receipt' : ''].filter(Boolean).join(' · ');
    return `
      <button class="entry" data-id="${t.id}">
        ${Icons.tile(Icons.category(t.category, t.type))}
        <span><span class="entry-title">${escapeHtml(t.category)}</span>${sub ? `<span class="entry-sub">${sub}</span>` : ''}</span>
        <span class="entry-amount ${t.type}">${fmt(t.amount)}</span>
      </button>`;
  }
  function bindEntries(container, rows) {
    $$('.entry', container).forEach(el => el.addEventListener('click', () => openTxnModal(rows.find(r => r.id == el.dataset.id))));
  }
  function renderEntries(container, rows, showDate) {
    container.innerHTML = rows.length ? rows.map(t => entryRow(t, showDate)).join('') : Icons.empty('📝', 'Nothing recorded this month.');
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
      box.innerHTML = state.txnRows.length ? Icons.empty('🔍', 'No entries match your search.') : Icons.empty('📝', 'No entries here yet. Use New entry to add one.');
      return;
    }
    const sum = (type) => rows.filter(t => t.type === type).reduce((s, t) => s + t.amount, 0);
    totals.innerHTML = `
      ${Icons.stat(['🧾', 'blue'], 'Entries', rows.length)}
      ${state.txnFilter.type !== 'expense' ? Icons.stat(['💰', 'green'], 'Money in', fmt(sum('income'))) : ''}
      ${state.txnFilter.type !== 'income' ? Icons.stat(['💸', 'orange'], 'Money out', fmt(sum('expense'))) : ''}
      ${state.txnFilter.type ? '' : Icons.stat(['⚖️', 'violet'], 'Difference', fmt(sum('income') - sum('expense')))}`;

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
  function openTxnModal(txn, type = 'expense') {
    if (!txn && demoOnly()) return;
    $('#txn-form').inert = isDemo(); // look, but not change
    $('#txn-form-error').classList.add('hidden');
    $('#txn-form').reset();
    currentTxnType = txn ? txn.type : type;
    setTxnTypeUI(currentTxnType);
    fillAccountSelect(txn ? txn.account_id : null);
    showReceipt(txn);
    // Interest entries follow their loan payment, so only the category, account and note can change here
    const linked = !!(txn && txn.repayment_id);
    $('#txn-linked').classList.toggle('hidden', !linked);
    ['#txn-amount', '#txn-date'].forEach(q => { $(q).disabled = linked; });
    $$('#txn-form-type .seg-btn').forEach(b => { b.disabled = linked; });
    if (txn) {
      $('#txn-modal-title').textContent = isDemo() ? 'Entry' : 'Edit entry';
      $('#txn-id').value = txn.id;
      $('#txn-amount').value = txn.amount;
      populateCategorySelect(txn.type);
      if (!state.categories.some(c => c.type === txn.type && c.name === txn.category)) $('#txn-category').add(new Option(txn.category)); // a removed category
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
    openModal('#txn-modal', isDemo() ? '[data-close]' : '#txn-amount');
  }
  function fillAccountSelect(id) {
    const sel = $('#txn-account');
    sel.innerHTML = '';
    sel.add(new Option('None', ''));
    state.accounts.forEach(a => sel.add(new Option(a.name, a.id)));
    if (id && !state.accounts.some(a => a.id === id)) sel.add(new Option('Closed account', id));
    sel.value = id || '';
    $('#txn-account-field').classList.toggle('hidden', !state.accounts.length && !id);
  }

  // ---------------- Receipt photo ----------------
  let removeReceipt = false;
  function showReceipt(txn) {
    removeReceipt = false;
    const has = !!(txn && txn.has_receipt);
    $('#receipt-current').classList.toggle('hidden', !has);
    $('#receipt-view').href = has ? `/api/transactions/${txn.id}/receipt` : '#';
    $('#receipt-label').textContent = has ? 'Replace receipt photo' : 'Receipt photo (optional)';
  }
  $('#receipt-remove').addEventListener('click', () => { removeReceipt = true; $('#receipt-current').classList.add('hidden'); });

  // Phone photos are several MB: resize to at most 1600px and save as JPEG under 850 KB
  async function shrinkPhoto(file) {
    let image;
    try { image = await createImageBitmap(file); } catch (e) { throw new Error('That photo could not be read. Use a JPG or PNG picture.'); }
    for (let size = 1600, quality = 0.82; size > 500; size *= 0.8, quality -= 0.06) {
      const scale = Math.min(1, size / Math.max(image.width, image.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise(done => canvas.toBlob(done, 'image/jpeg', quality));
      if (blob && blob.size < 850000) return blob;
    }
    throw new Error('That photo is too large');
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

  // Entries can be opened from Overview or Entries: reload whichever is showing.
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
      note: $('#txn-note').value.trim(),
      account_id: $('#txn-account').value || null
    };
    const save = $('[type=submit]', e.target);
    save.disabled = true;
    try {
      const file = $('#txn-receipt').files[0];
      const photo = file ? await shrinkPhoto(file) : null; // before saving, so a bad photo never leaves a half-saved entry
      const saved = id ? await api(`/api/transactions/${id}`, { method: 'PUT', body: payload }) : await api('/api/transactions', { method: 'POST', body: payload });
      let message = 'Entry saved';
      try {
        if (photo) await api(`/api/transactions/${saved.id}/receipt`, { method: 'PUT', raw: photo });
        else if (removeReceipt) await api(`/api/transactions/${saved.id}/receipt`, { method: 'DELETE' });
      } catch (err) { message = 'Entry saved, but the receipt was not. Open the entry to try again.'; }
      if (saved.type === 'expense' && message === 'Entry saved') message = await budgetMessage(saved) || message;
      closeModals();
      toast(message);
      refreshEntries();
    } catch (err) {
      $('#txn-form-error').textContent = err.message;
      $('#txn-form-error').classList.remove('hidden');
    } finally { save.disabled = false; }
  });

  // Warns when the entry just saved brings its category to 80% of the monthly budget or more
  async function budgetMessage(txn) {
    try {
      const b = (await api(`/api/budgets?month=${txn.txn_date.slice(0, 7)}`)).find(x => x.category === txn.category);
      if (!b || b.spent < b.amount * 0.8) return '';
      return b.spent > b.amount ? `Saved. ${b.category} is over budget by ${fmt(b.spent - b.amount)}` : `Saved. ${fmt(b.amount - b.spent)} left in the ${b.category} budget`;
    } catch (e) { return ''; }
  }
  $('#txn-delete-btn').addEventListener('click', async () => {
    const id = $('#txn-id').value;
    if (!id) return;
    if (!confirm('Delete this entry?')) return;
    await api(`/api/transactions/${id}`, { method: 'DELETE' });
    closeModals();
    toast('Entry deleted');
    refreshEntries();
  });

  // ---------------- Account & people ----------------
  async function loadAccount() {
    $('#account-username').textContent = state.me ? state.me.email || state.me.username : '';
    const locked = !state.me || state.me.mustChangePassword;
    $$('#reminders-panel, #categories-panel, #plan-panel').forEach(p => p.classList.toggle('hidden', locked));
    if (locked) return;
    window.App.loadReminders();
    window.App.loadPlan().catch(() => {});
    renderCategories();
    if (state.me.isAdmin) { loadUsers(); window.App.loadRequests(loadUsers); }
  }

  function renderCategories() {
    const own = state.categories.filter(c => c.own);
    $('#categories-list').innerHTML = own.length ? own.map(c => `
      <div class="user-row">${Icons.tile(Icons.category(c.name, c.type))}<div class="user-main"><span class="user-name">${escapeHtml(c.name)}</span><div class="user-meta">${c.type === 'income' ? 'Income' : 'Expense'}</div></div>
      <button class="btn-link danger" data-id="${c.id}" aria-label="Remove ${escapeHtml(c.name)}">Remove</button></div>`).join('') : Icons.empty('🏷️', 'You are using the standard categories.');
  }
  $('#category-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#category-error').classList.add('hidden');
    try {
      await api('/api/categories', { method: 'POST', body: { name: $('#category-name').value.trim(), type: $('#category-type').value } });
      $('#category-name').value = '';
      await loadCategories();
      renderCategories();
      toast('Category added');
    } catch (err) {
      $('#category-error').textContent = err.message;
      $('#category-error').classList.remove('hidden');
    }
  });
  $('#categories-list').addEventListener('click', async (e) => {
    const btn = e.target.closest('button');
    if (!btn || !confirm('Remove this category? Entries that use it keep it.')) return;
    await api(`/api/categories/${btn.dataset.id}`, { method: 'DELETE' });
    await loadCategories();
    renderCategories();
  });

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
      if (wasLocked) { await loadLists(); setView('dashboard'); }
    } catch (err) {
      errBox.textContent = err.message;
      errBox.classList.remove('hidden');
    }
  });

  let users = [];
  async function loadUsers() {
    users = await api('/api/admin/users');
    const box = $('#users-list');
    box.innerHTML = users.map(u => {
      const isMe = state.me && u.username.toLowerCase() === state.me.username.toLowerCase();
      const tags = [
        u.is_admin ? '<span class="pill">Admin</span>' : `<span class="pill">${u.plan.name}</span>`,
        u.disabled ? '<span class="pill">Disabled</span>' : '',
        u.must_change_password ? '<span class="pill">Temp password</span>' : ''
      ].join('');
      const emailBtn = `<button class="btn-link" data-act="email" data-id="${u.id}">${u.email ? 'Change email' : 'Add email'}</button>`;
      const actions = isMe ? `<span class="hint">That's you</span>${emailBtn}` : `
        ${emailBtn}
        ${u.is_admin ? '' : `<button class="btn-link" data-act="plan" data-id="${u.id}" data-name="${escapeHtml(u.username)}">Plan</button>`}
        <button class="btn-link" data-act="reset" data-id="${u.id}" data-name="${escapeHtml(u.username)}">Reset password</button>
        <button class="btn-link ${u.disabled ? '' : 'danger'}" data-act="${u.disabled ? 'enable' : 'disable'}" data-id="${u.id}" data-name="${escapeHtml(u.username)}">${u.disabled ? 'Enable' : 'Disable'}</button>
        ${u.is_admin ? '' : `<button class="btn-link danger" data-act="delete" data-id="${u.id}" data-name="${escapeHtml(u.username)}">Delete</button>`}`;
      return `
      <div class="user-row ${u.disabled ? 'is-disabled' : ''}">
        ${Icons.avatar(u.username)}
        <div class="user-main">
          <span class="user-name">${escapeHtml(u.username)}</span> ${tags}
          <div class="user-meta">${u.email ? escapeHtml(u.email) : 'No email: logs in with the username'} · ${u.entries} entries · ${u.loans} loans${u.is_admin ? '' : ` · ${u.plan.used}${u.plan.limit === null ? '' : ` of ${u.plan.limit}`} records used${u.plan.until ? `, until ${formatDate(u.plan.until)}` : ''}`}</div>
        </div>
        <div class="user-actions">${actions}</div>
      </div>`;
    }).join('');
  }

  function deleteUser(id, name) {
    form({
      title: `Delete ${name}?`,
      submit: 'Delete permanently',
      danger: true,
      fields: [{ id: 'username', label: `Type ${escapeHtml(name)} to confirm`, autocomplete: 'off', required: true, hint: 'This removes the account and all its entries, receipts, loans and plans. It cannot be undone. To only stop someone logging in, use Disable. Backups you made earlier still contain their data.' }],
      onSubmit: async (v) => {
        await api(`/api/admin/users/${id}`, { method: 'DELETE', body: v });
        toast(`${name} was deleted`);
        loadUsers();
      }
    });
  }

  function editEmail(user) {
    form({
      title: `Email for ${user.username}`,
      fields: [{ id: 'email', label: 'Email', type: 'email', value: user.email || '', autocomplete: 'off', required: true, max: 254, hint: 'They log in with this address, and password emails go to it. Check it carefully.' }],
      onSubmit: async (v) => {
        await api(`/api/admin/users/${user.id}/email`, { method: 'POST', body: v });
        state.me = await api('/api/me'); // it may be the admin's own
        toast('Email saved');
        loadAccount();
      }
    });
  }

  // "made" is the server's answer: the person, their temporary password, and whether it was emailed to them
  function showTempPassword(made, title) {
    const who = made.email || made.username;
    $('#temp-title').textContent = title;
    $('#temp-hint').textContent = made.emailed
      ? `We emailed ${who} this temporary password and a link to create their own. You do not need to do anything else.`
      : `No email was sent. Give this to ${who} yourself now. It is shown only once, and they must change it when they first log in.`;
    $('#temp-pw').textContent = made.tempPassword;
    openModal('#temp-modal', '#temp-copy');
  }

  $('#newuser-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const errBox = $('#newuser-error');
    errBox.classList.add('hidden');
    try {
      const r = await api('/api/admin/users', { method: 'POST', body: { email: $('#newuser-email').value.trim() } });
      $('#newuser-email').value = '';
      showTempPassword(r, 'Account created');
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
      if (act === 'plan') { await window.App.editPlan(users.find(u => u.id == id), loadUsers); return; }
      if (act === 'email') { editEmail(users.find(u => u.id == id)); return; }
      if (act === 'delete') { deleteUser(id, name); return; }
      if (act === 'reset') {
        if (!confirm(`Reset ${name}'s password? They will be signed out everywhere.`)) return;
        const r = await api(`/api/admin/users/${id}/reset`, { method: 'POST' });
        showTempPassword(r, 'Password reset');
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
    $('#toast').classList.add('hidden'); // it would cover the form's buttons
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

  // ---------------- Small forms, built from a list of fields ----------------
  let currentForm = null;
  function form(spec) {
    if (!spec.public && demoOnly()) return;
    currentForm = spec;
    const input = (f) => {
      const id = `f-${f.id}`, req = f.required ? 'required' : '', value = escapeHtml(f.value ?? '');
      if (f.type === 'checkbox') return `<label class="check"><input type="checkbox" id="${id}" ${f.value ? 'checked' : ''}> ${f.label}</label>`;
      if (f.type === 'heading') return `<h3 class="titled form-heading">${Icons.tile(f.icon)}${f.label}</h3>`;
      if (f.type === 'cards') return `<div class="choice-cards" role="radiogroup" aria-label="${f.label}">${f.options.map(o => `<label class="choice h-${o.icon[1]}"><input type="radio" name="${id}" value="${escapeHtml(o.value)}" ${o.value === f.value ? 'checked' : ''} required>${Icons.tile(o.icon)}<span><strong>${escapeHtml(o.title)}</strong><b>${o.price}</b><small>${o.text}</small></span></label>`).join('')}</div>`;
      let control;
      if (f.type === 'select') control = `<select id="${id}">${f.options.map(([v, l]) => `<option value="${escapeHtml(v)}" ${String(v) === String(f.value ?? '') ? 'selected' : ''}>${escapeHtml(l)}</option>`).join('')}</select>`;
      else if (f.type === 'money') control = `<input type="number" class="input-amount" inputmode="decimal" step="0.01" min="0.01" placeholder="0.00" id="${id}" value="${value}" ${req}>`;
      else control = `<input type="${f.type || 'text'}" id="${id}" value="${value}" ${req} placeholder="${escapeHtml(f.placeholder || '')}" ${f.autocomplete ? `autocomplete="${f.autocomplete}"` : ''} ${f.type === 'number' ? `step="${f.step || 0.01}"` : ''} ${f.min !== undefined ? `min="${f.min}"` : ''} ${f.max ? `maxlength="${f.max}"` : ''}>`;
      return `<label for="${id}">${f.label}</label>${control}`;
    };
    let html = '';
    for (let i = 0; i < spec.fields.length; i++) {
      const f = spec.fields[i], next = spec.fields[i + 1];
      const pair = f.half && next && next.half;
      html += pair ? `<div class="field-pair"><div>${input(f)}</div><div>${input(next)}</div></div>` : input(f);
      if (pair) i++;
      const hint = pair ? next.hint : f.hint;
      if (hint) html += `<p class="hint">${hint}</p>`;
    }
    $('#form-title').textContent = spec.title;
    $('#form-fields').innerHTML = html;
    $('#form-save').textContent = spec.submit || 'Save';
    $('#form-save').classList.toggle('btn-danger', !!spec.danger);
    $('#form-save').classList.toggle('btn-primary', !spec.danger);
    $('#form-delete').hidden = !spec.deleteText;
    $('#form-error').classList.add('hidden');
    $('#form-modal .modal').classList.toggle('modal-wide', !!spec.wide);
    openModal('#form-modal', '#form-fields input, #form-fields select');
    if (spec.onReady) spec.onReady();
  }
  async function runForm(work) {
    $$('#form-save, #form-delete').forEach(b => { b.disabled = true; });
    const spec = currentForm;
    try { await work(); closeModals(); if (spec.onDone) spec.onDone(); } catch (err) {
      $('#form-error').textContent = err.message;
      $('#form-error').classList.remove('hidden');
    }
    $$('#form-save, #form-delete').forEach(b => { b.disabled = false; });
  }
  $('#small-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const values = {};
    currentForm.fields.forEach(f => {
      if (f.type === 'heading') return;
      const el = f.type === 'cards' ? $(`[name=f-${f.id}]:checked`) : $(`#f-${f.id}`);
      values[f.id] = f.type === 'checkbox' ? el.checked : f.type === 'number' || f.type === 'money' ? parseFloat(el.value || 0) : f.type === 'password' ? el.value : el.value.trim();
    });
    runForm(() => currentForm.onSubmit(values));
  });
  $('#form-delete').addEventListener('click', () => { if (confirm(currentForm.deleteText)) runForm(currentForm.onDelete); });

  // ---------------- Print or save as PDF ----------------
  function print(title, html) {
    const old = document.title;
    $('#print-body').innerHTML = html;
    document.title = `${window.BRAND.name} ${title}`; // becomes the PDF file name
    window.addEventListener('afterprint', () => { document.title = old; }, { once: true });
    window.print();
  }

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
    navigator.serviceWorker.addEventListener('message', (e) => {
      if (state.me && !state.me.mustChangePassword && Object.hasOwn(VIEW_TITLES, e.data.view)) setView(e.data.view);
    });
  }

  // Shared with loans.js, plan.js, reports.js, import.js, reminders.js, subscription.js and access.js, which load after this file
  window.App = {
    $, $$, api, fmt, toast, escapeHtml, formatDate, todayStr, monthLabel, shiftMonth, chartAxis,
    openModal, closeModals, form, print, state, refreshEntries, showLogin, startSession, logout, showTempPassword, views: {}
  };
  document.addEventListener('DOMContentLoaded', async () => { await checkAuth(); window.App.start(); });
})();
