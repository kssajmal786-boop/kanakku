import { validDay, occurrenceDate } from './budgetEngine.js';

const PERIODS = { weekly: 52, monthly: 12, yearly: 1 };
const MAX_AMOUNT = 10000000000000;

export function loanPaymentDate(anchor, frequency, index) {
  if (!Object.hasOwn(PERIODS, frequency)) return null;
  return occurrenceDate(anchor, frequency, index);
}

export function validateLoan(loan) {
  const amount = n => Number.isSafeInteger(n) && n >= 0 && n <= MAX_AMOUNT;
  if (!loan || !String(loan.lender || '').trim() || !amount(loan.original) || loan.original === 0 ||
      !amount(loan.outstanding) || !Number.isFinite(loan.annualRate) || loan.annualRate < 0 || loan.annualRate > 1000 ||
      !Number.isInteger(loan.tenureMonths) || loan.tenureMonths < 1 || loan.tenureMonths > 1200 ||
      !validDay(loan.startDate) || !validDay(loan.nextDate) || loan.nextDate < loan.startDate ||
      !Object.hasOwn(PERIODS, loan.frequency) || !['reducing', 'interestOnly'].includes(loan.method)) {
    return false;
  }
  const maturity = occurrenceDate(loan.startDate, 'monthly', loan.tenureMonths);
  return !!maturity && loan.nextDate <= maturity &&
    (loan.method === 'interestOnly' || (amount(loan.installment) && (loan.installment > 0 || loan.outstanding === 0)));
}

// Estimate a fixed installment that pays the current balance by the original
// maturity date. This is independent of the lender's actual installment.
export function estimateInstallment(loan) {
  const candidate = { ...loan, method: 'reducing', installment: 1 };
  if (!validateLoan(candidate)) throw new Error('Invalid loan inputs');
  const maturity = occurrenceDate(candidate.startDate, 'monthly', candidate.tenureMonths);
  const periods = PERIODS[candidate.frequency];
  let count = 0;
  for (; count < periods * 101 + 2; count++) {
    const date = loanPaymentDate(candidate.nextDate, candidate.frequency, count);
    if (!date || date > maturity) break;
  }
  if (!count) throw new Error('No payments in the remaining term');
  const rate = candidate.annualRate / 100 / periods;
  return Math.ceil(rate === 0 ? candidate.outstanding / count :
    candidate.outstanding * rate / -Math.expm1(-count * Math.log1p(rate)));
}

/**
 * Fixed nominal annual rate, equal-length interest periods and minor-unit
 * rounding per payment. Interest-only loans repay the balance on the last
 * scheduled date within the original term. Fees and rate changes are excluded.
 */
export function calculateLoan(loan, extra = 0) {
  if (!validateLoan(loan) || !Number.isSafeInteger(extra) || extra < 0 || extra > MAX_AMOUNT) {
    throw new Error('Invalid loan inputs');
  }
  const periods = PERIODS[loan.frequency];
  const rate = loan.annualRate / 100 / periods;
  const maturity = occurrenceDate(loan.startDate, 'monthly', loan.tenureMonths);
  let balance = loan.outstanding;
  let totalInterest = 0;
  let totalPaid = 0;
  const schedule = [];
  const maxPeriods = periods * 100;
  for (let index = 0; balance > 0 && index < maxPeriods; index++) {
    const date = loanPaymentDate(loan.nextDate, loan.frequency, index);
    if (!date) break;
    const interest = Math.round(balance * rate);
    let principal;
    if (loan.method === 'interestOnly') {
      const next = loanPaymentDate(loan.nextDate, loan.frequency, index + 1);
      principal = !next || next > maturity ? balance : Math.min(balance, extra);
    } else {
      const regularPrincipal = loan.installment - interest;
      if (regularPrincipal + extra <= 0) {
        return { status: 'insufficient', schedule, totalInterest: null, totalPaid: null,
          completionDate: null, remaining: balance, firstInterest: interest };
      }
      principal = Math.min(balance, regularPrincipal + extra);
    }
    const payment = principal + interest;
    balance -= principal;
    totalInterest += interest;
    totalPaid += payment;
    if (!Number.isSafeInteger(totalInterest) || !Number.isSafeInteger(totalPaid)) {
      throw new Error('Loan estimate exceeds supported precision');
    }
    schedule.push({ date, payment, principal, interest, balance });
  }
  if (balance > 0) {
    return { status: 'limit', schedule, totalInterest: null, totalPaid: null, completionDate: null, remaining: balance };
  }
  return { status: 'paid', schedule, totalInterest, totalPaid,
    completionDate: schedule.at(-1)?.date || null, remaining: 0 };
}

export function compareLoan(loan, extra) {
  const baseline = calculateLoan(loan);
  const accelerated = calculateLoan(loan, extra);
  const comparable = baseline.status === 'paid' && accelerated.status === 'paid';
  return { baseline, accelerated,
    interestSaved: comparable ? baseline.totalInterest - accelerated.totalInterest : null,
    paymentsSaved: comparable ? baseline.schedule.length - accelerated.schedule.length : null,
    daysSaved: comparable && baseline.completionDate && accelerated.completionDate
      ? Math.max(0, Math.round((Date.parse(baseline.completionDate) - Date.parse(accelerated.completionDate)) / 86400000))
      : null };
}
