// Simple interest calculation for money lent out.
// interest = principal * (annual_rate/100) * (days_elapsed / 365)
// Repayments are applied first to accrued interest, then to principal,
// exactly like a real informal lending ledger.

function daysBetween(dateA, dateB) {
  const a = new Date(dateA + 'T00:00:00Z');
  const b = new Date(dateB + 'T00:00:00Z');
  return Math.max(0, Math.round((b - a) / (1000 * 60 * 60 * 24)));
}

/**
 * Computes the current state of a loan given its repayment history.
 * Repayments are applied chronologically. Interest continues to accrue
 * on the outstanding principal for the periods between repayments.
 */
function calculateLoan(loan, repayments, asOfDate) {
  const asOf = asOfDate || new Date().toISOString().slice(0, 10);
  const sorted = [...repayments].sort((x, y) => (x.repay_date < y.repay_date ? -1 : 1));

  let outstandingPrincipal = loan.principal;
  let accruedInterest = 0;
  let cursor = loan.start_date;
  let totalInterestPaid = 0;
  let totalPrincipalPaid = 0;
  const breakdown = []; // how each repayment was split

  for (const r of sorted) {
    const days = daysBetween(cursor, r.repay_date);
    const interestForPeriod = outstandingPrincipal * (loan.annual_rate / 100) * (days / 365);
    accruedInterest += interestForPeriod;

    let remaining = r.amount;
    const interestPortion = Math.min(remaining, accruedInterest);
    accruedInterest -= interestPortion;
    totalInterestPaid += interestPortion;
    remaining -= interestPortion;

    const principalPortion = Math.min(remaining, outstandingPrincipal);
    outstandingPrincipal -= principalPortion;
    totalPrincipalPaid += principalPortion;

    breakdown.push({ id: r.id, interest: round2(interestPortion), principal: round2(principalPortion) });
    cursor = r.repay_date;
  }

  // Accrue interest from the last event to "as of" date
  const finalDays = daysBetween(cursor, asOf);
  const finalInterest = outstandingPrincipal * (loan.annual_rate / 100) * (finalDays / 365);
  accruedInterest += finalInterest;

  const totalOutstanding = outstandingPrincipal + accruedInterest;

  return {
    outstandingPrincipal: round2(outstandingPrincipal),
    accruedInterest: round2(accruedInterest),
    totalOutstanding: round2(totalOutstanding),
    totalInterestPaid: round2(totalInterestPaid),
    totalPrincipalPaid: round2(totalPrincipalPaid),
    breakdown,
    daysActive: daysBetween(loan.start_date, asOf),
    isFullyRepaid: outstandingPrincipal <= 0.01 && accruedInterest <= 0.01
  };
}

function round2(n) {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

module.exports = { calculateLoan, daysBetween };
