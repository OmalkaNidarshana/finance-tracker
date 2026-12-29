// Works out what is due on a loan, and when.
// One payment: everything owed falls due on due_date.
// Several: equal monthly payments from due_date; the last one settles whatever is left.
const { calculateLoan } = require('../interest');
const { addMonths } = require('./dates');

const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

function loanSchedule(loan, repayments, today) {
  if (!loan.due_date) return null;
  const closed = loan.status === 'closed';
  const count = Math.max(1, loan.installments || 1);
  const paid = repayments.reduce((s, r) => s + r.amount, 0);
  const lastDate = addMonths(loan.due_date, count - 1);
  // What will still be owed when the final payment falls due, if nothing more is paid before then
  const owedAtEnd = calculateLoan(loan, repayments, lastDate > today ? lastDate : today).totalOutstanding;

  const amounts = [];
  if (count === 1) {
    amounts.push(round2(paid + owedAtEnd));
  } else {
    const r = loan.annual_rate / 1200;
    const each = round2(r ? (loan.principal * r) / (1 - (1 + r) ** -count) : loan.principal / count);
    let balance = loan.principal;
    for (let i = 0; i < count; i++) {
      const withInterest = balance * (1 + r);
      amounts.push(i < count - 1 ? each : round2(withInterest));
      balance = withInterest - each;
    }
  }

  let before = 0;
  const rows = amounts.map((amount, i) => {
    const date = addMonths(loan.due_date, i);
    const final = i === count - 1;
    const covered = Math.min(amount, Math.max(0, round2(paid - before)));
    before += amount;
    const isPaid = closed || (!final && covered >= amount - 0.01);
    const remaining = isPaid ? 0 : final && covered >= amount - 0.01 ? owedAtEnd : round2(amount - covered);
    return { no: i + 1, date, amount, remaining, status: isPaid ? 'paid' : date < today ? 'overdue' : 'due' };
  });

  const overdue = rows.filter((r) => r.status === 'overdue');
  const next = rows.find((r) => r.status !== 'paid') || null;
  return { rows, next, overdueAmount: round2(overdue.reduce((s, r) => s + r.remaining, 0)), overdueSince: overdue.length ? overdue[0].date : null };
}

module.exports = { loanSchedule, round2 };
