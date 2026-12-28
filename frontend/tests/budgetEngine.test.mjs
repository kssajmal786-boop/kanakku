import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseAmount, validDay, monthBounds, occurrenceDate, paymentOccurrences,
  calculateBudget, recurringSuggestions
} from '../js/services/budgetEngine.js';

const payment = (overrides = {}) => ({
  id: 'rent', title: 'Rent', amount: 100000, category: 'rent', currency: 'INR',
  dueDate: '2026-01-31', frequency: 'monthly', active: true, reminderDays: 3, paid: {}, ...overrides
});
const transaction = (overrides = {}) => ({
  id: 'tx1', merchant: 'Store', type: 'expense', category: 'food', amount: 25000,
  currency: 'INR', date: '2026-02-10T12:00:00Z', ...overrides
});

test('parses amounts into integer minor units without accepting invalid values', () => {
  assert.equal(parseAmount('12.34'), 1234);
  assert.equal(parseAmount('0.05'), 5);
  assert.equal(parseAmount('0'), 0);
  for (const value of ['', '-1', '1.234', '1e3', 'NaN', '9007199254740992']) {
    assert.equal(parseAmount(value), null);
  }
});

test('validates calendar dates and leap months', () => {
  assert.equal(validDay('2026-02-29'), false);
  assert.equal(validDay('2028-02-29'), true);
  assert.deepEqual(monthBounds('2028-02'), { start: '2028-02-01', end: '2028-02-29', days: 29 });
  assert.throws(() => monthBounds('2026-13'));
});

test('monthly and yearly recurrences retain the original day after short months', () => {
  assert.equal(occurrenceDate('2026-01-31', 'monthly', 1), '2026-02-28');
  assert.equal(occurrenceDate('2026-01-31', 'monthly', 2), '2026-03-31');
  assert.equal(occurrenceDate('2024-02-29', 'yearly', 4), '2028-02-29');
  assert.equal(occurrenceDate('2026-01-31', 'once', 1), null);
});

test('generates inclusive weekly dates and excludes paused future payments', () => {
  const weekly = payment({ dueDate: '2026-02-01', frequency: 'weekly' });
  assert.deepEqual(paymentOccurrences([weekly], '2026-02-08', '2026-02-22').map(p => p.date),
    ['2026-02-08', '2026-02-15', '2026-02-22']);
  assert.deepEqual(paymentOccurrences([{ ...weekly, active: false }], '2026-02-01', '2026-02-28'), []);
});

test('keeps paid snapshots after schedule edits or removal', () => {
  const p = payment({ active: false, archivedAt: '2026-03-01', amount: 120000,
    paid: { '2026-02-28': { title: 'Rent', amount: 100000, category: 'rent', transactionId: 'tx1' } } });
  const entries = paymentOccurrences([p], '2026-02-01', '2026-03-31');
  assert.equal(entries.length, 1);
  assert.equal(entries[0].amount, 100000);
  assert.equal(entries[0].isPaid, true);
});

test('calculates disposable and remaining without counting linked expenses twice', () => {
  const p = payment({ paid: { '2026-02-28': { title: 'Rent', amount: 100000, category: 'rent', transactionId: 'rent-tx' } } });
  const result = calculateBudget({
    month: '2026-02', today: '2026-02-10', currency: 'INR',
    plan: { expectedIncome: 500000, plannedSavings: 50000, categoryLimits: { food: 30000 } },
    payments: [p], transactions: [
      transaction(), transaction({ id: 'rent-tx', amount: 100000, category: 'rent' }),
      transaction({ id: 'other-currency', currency: 'USD' }),
      transaction({ id: 'deleted', deletedAt: '2026-02-11' }),
      transaction({ id: 'income', type: 'income' })
    ]
  });
  assert.equal(result.fixed, 100000);
  assert.equal(result.disposable, 350000);
  assert.equal(result.variable, 25000);
  assert.equal(result.remaining, 325000);
  assert.equal(result.daysLeft, 19);
  assert.equal(result.daily, Math.floor(325000 / 19));
  assert.equal(result.limits[0].warning, 'near');
});

test('unconfigured plans stay unset and threshold and pace warnings use actual spending', () => {
  const unset = calculateBudget({ month: '2026-02', today: '2026-02-10' });
  assert.equal(unset.disposable, null);
  assert.equal(unset.daily, null);
  const result = calculateBudget({ month: '2026-02', today: '2026-02-10',
    plan: { expectedIncome: 50000, plannedSavings: 0, categoryLimits: { food: 25000 } },
    transactions: [transaction()] });
  assert.equal(result.limits[0].warning, 'reached');
  assert.equal(result.paceAhead, true);
});

test('suggests matching recurring expenses and respects existing or dismissed items', () => {
  const records = [transaction({ date: '2026-01-10' }), transaction()];
  const suggestions = recurringSuggestions(records, []);
  assert.equal(suggestions.length, 1);
  assert.equal(suggestions[0].frequency, 'monthly');
  assert.equal(suggestions[0].dueDate, '2026-03-10');
  assert.deepEqual(recurringSuggestions(records, [], [suggestions[0].key]), []);
  assert.deepEqual(recurringSuggestions(records, [payment({ title: 'Store' })]), []);
});
