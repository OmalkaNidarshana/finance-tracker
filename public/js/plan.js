// Plan page: accounts, budgets, recurring entries and savings goals.
(() => {
  'use strict';
  const { $, $$, api, fmt, toast, escapeHtml, formatDate, todayStr, form, state } = window.App;
  const Icons = window.Icons;
  const KINDS = { cash: 'Cash', bank: 'Bank', card: 'Card' };
  const EVERY = { weekly: 'Every week', monthly: 'Every month', yearly: 'Every year' };
  const names = (type) => state.categories.filter(c => c.type === type).map(c => [c.name, `${Icons.category(c.name, type)[0]} ${c.name}`]);
  let data = {};

  async function load() {
    const [accounts, transfers, budgets, recurring, goals] = await Promise.all(
      ['accounts', 'transfers', `budgets?month=${todayStr().slice(0, 7)}`, 'recurring', 'goals'].map(u => api(`/api/${u}`)));
    data = { accounts, transfers, budgets, recurring, goals };
    state.accounts = accounts;

    $('#accounts-list').innerHTML = accounts.length ? `
      <p class="sum-line">Total <strong>${fmt(accounts.reduce((s, a) => s + a.balance, 0))}</strong></p>
      ${accounts.map(a => row('account', a.id, a.name, KINDS[a.kind], fmt(a.balance), Icons.account(a.kind))).join('')}
      ${transfers.length ? `<h3>Recent transfers</h3>${transfers.slice(0, 5).map(t => `
        <div class="repay-row">${Icons.tile(['🔄', 'teal'])}<span>${escapeHtml(t.from_name)} to ${escapeHtml(t.to_name)}<small>${formatDate(t.transfer_date)}${t.note ? ` · ${escapeHtml(t.note)}` : ''}</small></span>
        <span>${fmt(t.amount)}<button class="btn-link danger" data-del-transfer="${t.id}">Delete</button></span></div>`).join('')}` : ''}`
      : Icons.empty('🏦', 'Add your cash, bank accounts and cards, then choose one when you record an entry to see each balance.');
    $('#add-transfer').classList.toggle('hidden', accounts.length < 2);

    $('#budgets-list').innerHTML = budgets.length ? budgets.map(b => {
      const pct = Math.round((b.spent / b.amount) * 100);
      const level = pct > 100 ? 'over' : pct >= 80 ? 'near' : '';
      const left = b.amount - b.spent;
      return row('budget', b.id, b.category, left < 0 ? `Over by ${fmt(-left)}` : `${fmt(left)} left${level ? ', nearly used up' : ''}`, `${fmt(b.spent)} of ${fmt(b.amount)}`, Icons.category(b.category, 'expense'), pct, level);
    }).join('') : Icons.empty('🎯', 'Set a monthly limit for a category and see how much is left.');

    $('#recurring-list').innerHTML = recurring.length ? recurring.map(r => row('recurring', r.id, r.note || r.category,
      `${r.note ? `${escapeHtml(r.category)} · ` : ''}${EVERY[r.frequency]}, ${r.active ? `next ${formatDate(r.next_date)}` : 'paused'}`, `${r.type === 'income' ? '+' : '−'} ${fmt(r.amount)}`, Icons.category(r.category, r.type))).join('')
      : Icons.empty('🔁', 'Salary, rent and bills can add themselves on the right day.');

    $('#goals-list').innerHTML = goals.length ? goals.map(g => {
      const pct = Math.min(100, Math.round((g.saved / g.target_amount) * 100));
      const left = g.target_amount - g.saved;
      let sub = left <= 0 ? '🎉 Reached' : `${fmt(left)} to go`;
      if (left > 0 && g.target_date) {
        const months = Math.ceil((new Date(g.target_date) - new Date(todayStr())) / (86400000 * 30.44));
        sub += months > 0 ? `, ${fmt(left / months)} a month until ${formatDate(g.target_date)}` : `, was planned for ${formatDate(g.target_date)}`;
      }
      return `<div class="goal">${row('goal', g.id, g.name, sub, `${fmt(g.saved)} of ${fmt(g.target_amount)}`, Icons.goal(g.name), pct)}
        <button class="btn btn-outline" data-pay="${g.id}">Add or take out money</button></div>`;
    }).join('') : Icons.empty('🏆', 'Save towards something: a trip, a phone, an emergency fund.');
  }

  function row(kind, id, title, sub, value, icon, pct, level = '') {
    return `<button class="entry plan-row" data-kind="${kind}" data-id="${id}">
      ${Icons.tile(icon)}
      <span><span class="entry-title">${escapeHtml(title)}</span><span class="entry-sub ${level === 'over' ? 'late' : ''}">${kind === 'recurring' ? sub : escapeHtml(sub)}</span></span>
      <span class="plan-value">${value}</span>
      ${pct === undefined ? '' : `<span class="progress ${level}"><i style="width:${Math.min(100, pct)}%"></i></span>`}
    </button>`;
  }

  // Shared by all four editors: create or update, then reload
  const save = (url, item, message, extra = () => ({})) => async (v) => {
    const body = { ...v, ...extra(v) };
    const r = item ? await api(`${url}/${item.id}`, { method: 'PUT', body }) : await api(url, { method: 'POST', body });
    toast(r.added ? `${message}, ${r.added} ${r.added === 1 ? 'entry' : 'entries'} added` : message);
    load();
  };
  const remove = (url, item) => async () => {
    const r = await api(`${url}/${item.id}`, { method: 'DELETE' });
    toast(r.closed ? 'Account closed' : 'Deleted');
    load();
  };

  const editors = {
    account: (a) => form({
      title: a ? 'Edit account' : 'New account',
      fields: [
        { id: 'name', label: 'Name', value: a && a.name, required: true, placeholder: 'e.g. Savings account' },
        { id: 'kind', label: 'Kind', type: 'select', options: Object.entries(KINDS), value: a ? a.kind : 'bank', half: true },
        { id: 'opening_balance', label: 'Starting balance (Rs)', type: 'number', value: a ? a.opening_balance : 0, half: true, hint: 'What it held before the first entry you record here. Use a minus for money owed on a card.' }
      ],
      onSubmit: save('/api/accounts', a, 'Account saved'),
      deleteText: a && `Remove "${a.name}"? Past entries are kept, but its balance no longer counts in your total.`,
      onDelete: a && remove('/api/accounts', a)
    }),
    budget: (b) => form({
      title: b ? `Budget for ${b.category}` : 'New budget',
      fields: [
        ...(b ? [] : [{ id: 'category', label: 'Category', type: 'select', options: names('expense').filter(([n]) => !data.budgets.some(x => x.category === n)) }]),
        { id: 'amount', label: 'Limit per month (Rs)', type: 'money', value: b && b.amount, required: true }
      ],
      onSubmit: save('/api/budgets', null, 'Budget saved', () => (b ? { category: b.category } : {})),
      deleteText: b && `Remove the budget for ${b.category}? Your entries are kept.`,
      onDelete: b && remove('/api/budgets', b)
    }),
    recurring: (r) => form({
      title: r ? 'Edit recurring entry' : 'New recurring entry',
      fields: [
        { id: 'type', label: 'Type', type: 'select', options: [['expense', 'Expense'], ['income', 'Income']], value: r ? r.type : 'expense', half: true },
        { id: 'category', label: 'Category', type: 'select', options: withCurrent(names(r ? r.type : 'expense'), r && r.category), value: r && r.category, half: true },
        { id: 'amount', label: 'Amount (Rs)', type: 'money', value: r && r.amount, required: true },
        { id: 'frequency', label: 'Repeats', type: 'select', options: Object.entries(EVERY), value: r ? r.frequency : 'monthly', half: true },
        { id: 'start_date', label: 'First date', type: 'date', value: r ? r.start_date : todayStr(), required: true, half: true, hint: r ? 'Changes apply to future entries only.' : 'If this is in the past, the entries since then are added now.' },
        { id: 'account_id', label: 'Account', type: 'select', options: [['', 'None'], ...data.accounts.map(a => [a.id, a.name])], value: r ? r.account_id || '' : '' },
        { id: 'note', label: 'Note (optional)', value: r && r.note, placeholder: 'e.g. House rent' },
        ...(r ? [{ id: 'active', label: 'Active', type: 'checkbox', value: !!r.active }] : [])
      ],
      onReady: () => $('#f-type').addEventListener('change', (e) => {
        $('#f-category').innerHTML = names(e.target.value).map(([v, l]) => `<option value="${escapeHtml(v)}">${escapeHtml(l)}</option>`).join('');
      }),
      onSubmit: save('/api/recurring', r, 'Recurring entry saved'),
      deleteText: r && 'Stop and delete this recurring entry? Entries already added are kept.',
      onDelete: r && remove('/api/recurring', r)
    }),
    goal: (g) => form({
      title: g ? 'Edit goal' : 'New savings goal',
      fields: [
        { id: 'name', label: 'What are you saving for?', value: g && g.name, required: true },
        { id: 'target_amount', label: 'Target (Rs)', type: 'money', value: g && g.target_amount, required: true },
        { id: 'target_date', label: 'Target date (optional)', type: 'date', value: g && g.target_date }
      ],
      onSubmit: save('/api/goals', g, 'Goal saved'),
      deleteText: g && `Delete the goal "${g.name}"?`,
      onDelete: g && remove('/api/goals', g)
    })
  };
  const withCurrent = (options, current) => (!current || options.some(([v]) => v === current) ? options : [[current, current], ...options]);

  function transfer() {
    const options = data.accounts.map(a => [a.id, `${a.name} (${fmt(a.balance)})`]);
    form({
      title: 'Transfer between accounts',
      submit: 'Record transfer',
      fields: [
        { id: 'from_account', label: 'From', type: 'select', options },
        { id: 'to_account', label: 'To', type: 'select', options, value: data.accounts[1].id },
        { id: 'amount', label: 'Amount (Rs)', type: 'money', required: true },
        { id: 'transfer_date', label: 'Date', type: 'date', value: todayStr(), required: true },
        { id: 'note', label: 'Note (optional)' }
      ],
      onSubmit: save('/api/transfers', null, 'Transfer recorded')
    });
  }
  function payGoal(g) {
    form({
      title: g.name,
      fields: [
        { id: 'way', label: 'What are you doing?', type: 'select', options: [['1', 'Adding money'], ['-1', 'Taking money out']] },
        { id: 'amount', label: 'Amount (Rs)', type: 'money', required: true, hint: 'This tracks progress only. It does not change your entries or accounts.' }
      ],
      onSubmit: async (v) => {
        await api(`/api/goals/${g.id}/payments`, { method: 'POST', body: { amount: v.amount * v.way } });
        toast('Goal updated');
        load();
      }
    });
  }

  $('#view-plan').addEventListener('click', async (e) => {
    const btn = e.target.closest('button');
    if (!btn) return;
    const d = btn.dataset;
    if (d.new) {
      if (d.new === 'budget' && names('expense').every(([n]) => data.budgets.some(x => x.category === n))) { toast('Every category already has a budget'); return; }
      editors[d.new](null);
    } else if (d.kind) {
      const list = { account: 'accounts', budget: 'budgets', recurring: 'recurring', goal: 'goals' }[d.kind];
      editors[d.kind](data[list].find(x => x.id == d.id));
    } else if (d.pay) payGoal(data.goals.find(g => g.id == d.pay));
    else if (btn.id === 'add-transfer') transfer();
    else if (d.delTransfer && confirm('Delete this transfer?')) {
      await api(`/api/transfers/${d.delTransfer}`, { method: 'DELETE' });
      toast('Transfer deleted');
      load();
    }
  });

  window.App.views.plan = load;
})();
