// Loans page: money lent out and money owed, due dates, statements.
(() => {
  'use strict';
  const { $, $$, api, fmt, toast, escapeHtml, formatDate, todayStr, openModal, closeModals, form, print, state } = window.App;
  const Icons = window.Icons;
  let direction = 'lent';

  function dueLine(l) {
    const s = l.schedule;
    if (!s || !s.next) return '';
    if (s.overdueSince) return `<span class="due late">⏰ Overdue: ${fmt(s.overdueAmount)} since ${formatDate(s.overdueSince)}</span>`;
    return `<span class="due">📅 Next: ${fmt(s.next.remaining)} on ${formatDate(s.next.date)}</span>`;
  }

  async function load() {
    const all = await api('/api/loans');
    const loans = all.filter(l => l.direction === direction);
    const box = $('#loans-list');
    renderStats(loans.filter(l => l.status === 'active'));
    if (!loans.length) {
      box.innerHTML = direction === 'lent' ? Icons.empty('🤝', 'No loans yet. Use New loan to record money you lend.') : Icons.empty('🎉', 'Nothing owed. Use New loan to record money you borrow.');
      return;
    }
    box.innerHTML = loans.map(l => {
      const closed = l.status === 'closed';
      const paid = closed ? 100 : Math.min(100, Math.round((l.calc.totalPrincipalPaid / l.principal) * 100));
      const lent = direction === 'lent';
      return `
      <button class="loan-card ${closed ? 'closed' : ''}" data-id="${l.id}">
        <span class="loan-top">${Icons.avatar(l.borrower)}<span class="loan-who"><span>${escapeHtml(l.borrower)}</span><span class="loan-meta">${lent ? 'Lent' : 'Borrowed'} ${formatDate(l.start_date)}, ${l.annual_rate ? `${l.annual_rate}% a year` : 'interest-free'}</span></span>${closed ? '<span class="pill good">✅ Settled</span>' : l.schedule && l.schedule.overdueSince ? '<span class="pill bad">Late</span>' : ''}</span>
        <span class="loan-owed">${fmt(closed ? l.principal : l.calc.totalOutstanding)}</span>
        <span class="loan-meta">${closed ? 'fully repaid' : l.calc.accruedInterest ? `owed today, including ${fmt(l.calc.accruedInterest)} interest` : 'owed today'}</span>
        <span class="progress"><i style="width:${paid}%"></i></span>
        <span class="loan-meta">${paid}% of ${fmt(l.principal)} principal repaid</span>
        ${dueLine(l)}
      </button>`;
    }).join('');
    $$('.loan-card', box).forEach(card => card.addEventListener('click', () => openDetail(loans.find(l => l.id == card.dataset.id))));
  }

  // Totals for the active loans being shown
  function renderStats(active) {
    const sum = (f) => active.reduce((s, l) => s + f(l), 0);
    const late = active.filter(l => l.schedule && l.schedule.overdueSince);
    const lent = direction === 'lent';
    $('#loan-stats').innerHTML = active.length ? [
      Icons.stat([lent ? '💰' : '💸', lent ? 'green' : 'orange'], lent ? 'Owed to you' : 'You owe', fmt(sum(l => l.calc.totalOutstanding)), `${active.length} active ${active.length === 1 ? 'loan' : 'loans'}`),
      Icons.stat(['📈', 'violet'], 'Interest so far', fmt(sum(l => l.calc.accruedInterest)), 'not yet paid'),
      late.length ? Icons.stat(['⏰', 'red'], 'Overdue', fmt(late.reduce((s, l) => s + l.schedule.overdueAmount, 0)), `${late.length} ${late.length === 1 ? 'loan' : 'loans'} late`)
        : Icons.stat(['✅', 'teal'], 'Overdue', 'None', 'Everything is on time')
    ].join('') : '';
  }

  $('#loan-direction').addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    showDirection(btn.dataset.direction);
    load();
  });
  function showDirection(value) {
    direction = value;
    $$('#loan-direction .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.direction === value));
  }

  // Used by the Delete buttons in the loan window and in its edit form
  const deleteText = (loan) => `Delete the loan for ${loan.borrower} and its payment history? This cannot be undone. Income or expense entries already recorded stay.`;
  async function removeLoan(loan) {
    await api(`/api/loans/${loan.id}`, { method: 'DELETE' });
    toast('Loan deleted');
    load();
  }

  function editLoan(loan) {
    const lent = (loan ? loan.direction : direction) === 'lent';
    form({
      title: loan ? 'Edit loan' : lent ? 'New loan: money you lend' : 'New loan: money you owe',
      submit: loan ? 'Save changes' : 'Record loan',
      fields: [
        { id: 'borrower', label: lent ? "Borrower's name" : 'Who do you owe?', value: loan && loan.borrower, required: true },
        { id: 'principal', label: 'Amount (Rs)', type: 'money', value: loan && loan.principal, required: true },
        { id: 'annual_rate', label: 'Interest per year (%)', type: 'number', min: 0, value: loan ? loan.annual_rate : 0, half: true },
        { id: 'start_date', label: lent ? 'Date lent' : 'Date borrowed', type: 'date', value: loan ? loan.start_date : todayStr(), required: true, half: true, hint: 'Simple interest: amount × rate × time. Use 0 for an interest-free loan.' },
        { id: 'due_date', label: 'First payment due (optional)', type: 'date', value: loan && loan.due_date, half: true },
        { id: 'installments', label: 'Monthly payments', type: 'number', min: 1, step: 1, value: loan ? loan.installments : 1, half: true, hint: 'Leave at 1 if everything is paid back at once.' },
        ...(lent ? [{ id: 'phone', label: 'WhatsApp number (optional)', type: 'tel', value: loan && loan.phone, placeholder: 'With country code, e.g. 94 77 123 4567' }] : []),
        { id: 'notes', label: 'Notes (optional)', value: loan && loan.notes, placeholder: 'Reason, agreement terms, etc.' }
      ],
      onSubmit: async (v) => {
        const body = { ...v, direction: lent ? 'lent' : 'borrowed' };
        if (loan) await api(`/api/loans/${loan.id}`, { method: 'PUT', body }); else await api('/api/loans', { method: 'POST', body });
        toast(loan ? 'Loan updated' : 'Loan recorded');
        load();
      },
      deleteText: loan && deleteText(loan),
      onDelete: () => removeLoan(loan)
    });
  }
  $('#open-add-loan').addEventListener('click', () => editLoan(null));

  const STATUS = { paid: 'Paid', overdue: 'Overdue', due: 'Due' };
  function scheduleTable(l) {
    if (!l.schedule) return '';
    return `<h3>Payment plan</h3><div class="table-wrap"><table>
      <thead><tr><th>Due</th><th class="num">Amount</th><th class="num">Left to pay</th><th>Status</th></tr></thead>
      <tbody>${l.schedule.rows.map(r => `<tr><td>${formatDate(r.date)}</td><td class="num">${fmt(r.amount)}</td><td class="num">${fmt(r.remaining)}</td><td class="${r.status === 'overdue' ? 'late' : ''}">${STATUS[r.status]}</td></tr>`).join('')}</tbody>
    </table></div><p class="hint">The last payment is an estimate. It settles whatever is left, with interest to that day.</p>`;
  }

  function openDetail(loan) {
    const c = loan.calc;
    const lent = loan.direction === 'lent';
    const s = loan.schedule;
    $('#loan-detail-title').textContent = loan.borrower;
    $('#loan-detail-body').innerHTML = `
      <div class="detail-owed">${lent ? 'Owed to you today' : 'You owe today'}<strong>${fmt(c.totalOutstanding)}</strong>${s && s.next && loan.status === 'active' ? dueLine(loan) : ''}</div>
      <div class="actions">
        <button class="btn btn-outline" data-act="edit"><span aria-hidden="true">✏️</span>Edit</button>
        <button class="btn btn-outline" data-act="statement"><span aria-hidden="true">📄</span>Statement</button>
        ${lent && loan.status === 'active' ? '<button class="btn btn-outline" data-act="whatsapp"><span aria-hidden="true">💬</span>WhatsApp reminder</button>' : ''}
        <button class="btn btn-danger" data-act="delete"><span aria-hidden="true">🗑️</span>Delete</button>
      </div>
      <dl class="stats">
        <div><dt>Principal left</dt><dd>${fmt(c.outstandingPrincipal)}</dd></div>
        <div><dt>Interest accrued</dt><dd>${fmt(c.accruedInterest)}</dd></div>
        <div><dt>${lent ? 'Originally lent' : 'Originally borrowed'}</dt><dd>${fmt(loan.principal)}</dd></div>
        <div><dt>Interest rate</dt><dd>${loan.annual_rate}% a year</dd></div>
        <div><dt>${lent ? 'Date lent' : 'Date borrowed'}</dt><dd>${formatDate(loan.start_date)}</dd></div>
        <div><dt>Interest paid so far</dt><dd>${fmt(c.totalInterestPaid)}</dd></div>
      </dl>
      ${loan.notes ? `<p class="hint detail-note">${escapeHtml(loan.notes)}</p>` : ''}
      ${loan.status === 'active' ? `
      <h3 id="repay-title">Log a payment</h3>
      <form id="repay-form" class="form repay-form">
        <div class="field-pair">
          <div><label for="repay-amount">Amount (Rs)</label><input type="number" inputmode="decimal" step="0.01" min="0.01" id="repay-amount" required></div>
          <div><label for="repay-date">Date</label><input type="date" id="repay-date" min="${loan.start_date}" value="${todayStr()}" required></div>
        </div>
        ${loan.annual_rate ? `<label class="check"><input type="checkbox" id="repay-track" checked> Add the interest part to my ${lent ? 'income' : 'expenses'}</label>` : ''}
        <button type="submit" class="btn btn-primary">Log payment</button>
        <p id="repay-error" class="form-error hidden" role="alert"></p>
      </form>` : ''}
      <h3>${lent ? 'Payments received' : 'Payments made'}</h3>
      ${loan.repayments.length ? loan.repayments.map(r => `
        <div class="repay-row"><span>${formatDate(r.repay_date)}<small>${r.interest ? `${fmt(r.interest)} interest, ` : ''}${fmt(r.principal)} principal</small></span>
          <span>${fmt(r.amount)}<button class="btn-link danger" data-del="${r.id}" aria-label="Delete payment of ${fmt(r.amount)} on ${formatDate(r.repay_date)}">Delete</button></span></div>
      `).join('') : '<p class="empty">None yet.</p>'}
      ${scheduleTable(loan)}`;

    const body = $('#loan-detail-body');
    body.onclick = async (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      if (btn.dataset.act === 'edit') { closeModals(); editLoan(loan); }
      if (btn.dataset.act === 'delete') {
        if (!confirm(deleteText(loan))) return;
        btn.disabled = true;
        try { await removeLoan(loan); closeModals(); } catch (err) { toast(err.message); btn.disabled = false; }
      }
      if (btn.dataset.act === 'statement') statement(loan);
      if (btn.dataset.act === 'whatsapp') window.open(whatsappLink(loan), '_blank', 'noopener');
      if (btn.dataset.del) {
        if (!confirm('Delete this payment? Any income or expense entry made from it is removed too.')) return;
        try {
          await api(`/api/loans/${loan.id}/repayments/${btn.dataset.del}`, { method: 'DELETE' });
          toast('Payment deleted');
          reopen(loan.id);
        } catch (err) { toast(err.message); }
      }
    };
    const repay = $('#repay-form');
    if (repay) repay.addEventListener('submit', async (e) => {
      e.preventDefault();
      const track = $('#repay-track');
      try {
        await api(`/api/loans/${loan.id}/repayments`, {
          method: 'POST',
          body: { amount: parseFloat($('#repay-amount').value), repay_date: $('#repay-date').value, track_interest: !!(track && track.checked) }
        });
        toast('Payment logged');
        closeModals();
        load();
      } catch (err) {
        $('#repay-error').textContent = err.message;
        $('#repay-error').classList.remove('hidden');
      }
    });
    openModal('#loan-detail-modal', '[data-close]');
  }
  async function reopen(id) {
    const fresh = await api(`/api/loans/${id}`);
    closeModals();
    load();
    openDetail(fresh);
  }

  function whatsappLink(loan) {
    const s = loan.schedule;
    const due = s && s.next ? (s.overdueSince ? `${fmt(s.overdueAmount)} has been due since ${formatDate(s.overdueSince)}.` : `The next payment of ${fmt(s.next.remaining)} is due on ${formatDate(s.next.date)}.`) : '';
    const message = [`Hello ${loan.borrower}, a reminder about your loan of ${fmt(loan.principal)} from ${formatDate(loan.start_date)}.`, due, `Total owed today: ${fmt(loan.calc.totalOutstanding)}. Thank you.`].filter(Boolean).join(' ');
    return `https://wa.me/${loan.phone.replace(/\D/g, '')}?text=${encodeURIComponent(message)}`;
  }

  function statement(loan) {
    const c = loan.calc;
    const lent = loan.direction === 'lent';
    print(`Loan statement ${loan.borrower}`, `
      <h1>Loan statement</h1>
      <p>${lent ? 'Borrower' : 'Lender'}: <strong>${escapeHtml(loan.borrower)}</strong><br>Statement date: ${formatDate(todayStr())}</p>
      <table><tbody>
        <tr><td>Amount ${lent ? 'lent' : 'borrowed'} on ${formatDate(loan.start_date)}</td><td class="num">${fmt(loan.principal)}</td></tr>
        <tr><td>Interest rate</td><td class="num">${loan.annual_rate}% a year, simple</td></tr>
        <tr><td>Interest paid</td><td class="num">${fmt(c.totalInterestPaid)}</td></tr>
        <tr><td>Principal repaid</td><td class="num">${fmt(c.totalPrincipalPaid)}</td></tr>
        <tr><td>Principal left</td><td class="num">${fmt(c.outstandingPrincipal)}</td></tr>
        <tr><td>Interest accrued to today</td><td class="num">${fmt(c.accruedInterest)}</td></tr>
        <tr class="total"><td>Total owed today</td><td class="num">${fmt(c.totalOutstanding)}</td></tr>
      </tbody></table>
      <h2>Payments</h2>
      ${loan.repayments.length ? `<table><thead><tr><th>Date</th><th class="num">Amount</th><th class="num">Interest</th><th class="num">Principal</th></tr></thead>
        <tbody>${loan.repayments.map(r => `<tr><td>${formatDate(r.repay_date)}</td><td class="num">${fmt(r.amount)}</td><td class="num">${fmt(r.interest)}</td><td class="num">${fmt(r.principal)}</td></tr>`).join('')}</tbody></table>` : '<p>No payments yet.</p>'}
      ${scheduleTable(loan).replace(/h3>/g, 'h2>')}`);
  }

  window.App.newLoan = () => { showDirection('lent'); editLoan(null); };
  window.App.views.loans = load;
})();
