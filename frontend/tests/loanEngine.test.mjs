import test from 'node:test';
import assert from 'node:assert/strict';
import { validateLoan, calculateLoan, compareLoan, loanPaymentDate, estimateInstallment } from '../js/services/loanEngine.js';

const loan = {
  lender: 'Example', original: 100000, outstanding: 100000, annualRate: 12,
  startDate: '2026-01-01', nextDate: '2026-02-01', tenureMonths: 3,
  frequency: 'monthly', method: 'reducing', installment: 35000
};

test('reducing balance separates principal and interest and rounds each period', () => {
  const result = calculateLoan(loan);
  assert.equal(result.status, 'paid');
  assert.deepEqual(result.schedule.map(p => [p.principal, p.interest, p.balance]),
    [[34000, 1000, 66000], [34340, 660, 31660], [31660, 317, 0]]);
  assert.equal(result.totalInterest, 1977);
  assert.equal(result.totalPaid, 101977);
  assert.equal(result.completionDate, '2026-04-01');
});

test('zero interest and extra principal finish earlier', () => {
  const comparison = compareLoan({ ...loan, annualRate: 0, installment: 25000 }, 25000);
  assert.equal(comparison.baseline.schedule.length, 4);
  assert.equal(comparison.accelerated.schedule.length, 2);
  assert.equal(comparison.interestSaved, 0);
  assert.equal(comparison.paymentsSaved, 2);
  assert.ok(comparison.daysSaved > 0);
});

test('estimates installments from the remaining term, including zero interest', () => {
  assert.equal(estimateInstallment({ ...loan, annualRate: 0 }), 33334);
  const installment = estimateInstallment(loan);
  assert.ok(installment > 33334 && installment < 35000);
  assert.equal(calculateLoan({ ...loan, installment }).completionDate, '2026-04-01');
});

test('interest-only payments retain principal until the final payment', () => {
  const comparison = compareLoan({ ...loan, method: 'interestOnly' }, 25000);
  assert.deepEqual(comparison.baseline.schedule.map(p => p.principal), [0, 0, 100000]);
  assert.equal(comparison.baseline.totalInterest, 3000);
  assert.equal(comparison.accelerated.totalInterest, 2250);
  assert.equal(comparison.interestSaved, 750);
  assert.equal(comparison.baseline.completionDate, '2026-04-01');
});

test('insufficient payments do not produce a false completion date', () => {
  const comparison = compareLoan({ ...loan, installment: 1000 }, 1000);
  assert.equal(comparison.baseline.status, 'insufficient');
  assert.equal(comparison.baseline.completionDate, null);
  assert.equal(comparison.accelerated.status, 'paid');
  assert.equal(comparison.interestSaved, null);
});

test('validates dates, amounts, rates and frequency', () => {
  assert.equal(validateLoan(loan), true);
  for (const changes of [{ annualRate: -1 }, { outstanding: -1 }, { installment: 0 },
    { nextDate: '2026-05-01' }, { startDate: '2026-02-30' }, { frequency: 'unknown' },
    { tenureMonths: 0 }, { original: NaN }]) {
    assert.equal(validateLoan({ ...loan, ...changes }), false);
  }
  assert.throws(() => calculateLoan(loan, -1));
});

test('payment dates preserve month-end anchors and support weekly and yearly schedules', () => {
  assert.equal(loanPaymentDate('2026-01-31', 'monthly', 2), '2026-03-31');
  assert.equal(loanPaymentDate('2026-01-01', 'weekly', 2), '2026-01-15');
  assert.equal(loanPaymentDate('2024-02-29', 'yearly', 4), '2028-02-29');
});
