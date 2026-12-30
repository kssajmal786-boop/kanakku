import test from 'node:test';
import assert from 'node:assert/strict';
import { safeToSpend, calendarEvents, checkAffordability, reminderSchedule, balanceLedgerSnapshot } from '../js/services/financialPlanning.js';
import { spendingInsights } from '../js/services/spendingInsights.js';
import { answerFinancialQuestion } from '../js/services/financialAnswers.js';

const today = '2026-04-21';
const payment = { id: 'rent', title: 'Rent', amount: 100000, currency: 'INR',
  category: 'rent', dueDate: '2026-04-25', frequency: 'monthly', paid: {} };
const txn = (id, date, amount, category = 'food', extra = {}) =>
  ({ id, date, amount, category, type: 'expense', currency: 'INR', source: 'manual', merchant: 'Cafe', ...extra });
const base = { today, currency: 'INR', plan: { expectedIncome: 500000, plannedSavings: 50000 },
  payments: [payment], loans: [], items: [], transactions: [
    txn('salary', '2026-04-01', 400000, 'salary', { type: 'income' }),
    txn('food', today, 100000),
  ], preferences: {} };

test('planning reserves commitments once and never treats expected income as a bank balance', () => {
  const g = safeToSpend(base);
  assert.equal(g.mode, 'budget estimate');
  assert.equal(g.remaining, 250000);
  assert.equal(g.daysLeft, 10);
  assert.equal(g.daily, 25000);
  assert.equal(g.weekly, 175000);
  assert.equal(checkAffordability(30000, g).level, 'requires caution');
  assert.equal(checkAffordability(300000, g).level, 'not recommended');
  const confirmed = safeToSpend({ ...base, preferences: { confirmedBalance: 200000, balanceDate: today,
    balanceLedgerSnapshot: balanceLedgerSnapshot(base.transactions, 'INR', today) } });
  assert.equal(confirmed.remaining, 150000);
  assert.equal(confirmed.daily, 5000);
  const stale = safeToSpend({ ...base, preferences: { confirmedBalance: 200000, balanceDate: '2026-04-20' } });
  assert.equal(stale.mode, 'budget estimate');
  const changedLedger = safeToSpend({ ...base, transactions: [...base.transactions, txn('new', today, 100)],
    preferences: { confirmedBalance: 200000, balanceDate: today,
      balanceLedgerSnapshot: balanceLedgerSnapshot(base.transactions, 'INR', today) } });
  assert.equal(changedLedger.mode, 'budget estimate');
  assert.equal(safeToSpend({ ...base, plan: { ...base.plan, monthlySpendingLimit: 200000 } }).remaining, 0);
  assert.equal(safeToSpend({ today }).daily, null);
});

test('calendar projects recurring payments and avoids explicitly linked loan duplicates', () => {
  const loan = { id: 'l1', lender: 'Bank', currency: 'INR', outstanding: 500000, installment: 20000,
    nextDate: '2026-04-25', frequency: 'monthly' };
  const events = calendarEvents({ today, currency: 'INR', loans: [loan],
    payments: [{ ...payment, id: 'emi', loanId: 'l1', amount: 20000 }],
    items: [{ id: 'r', kind: 'reminder', title: 'Check', amount: 0, currency: 'INR',
      dueDate: '2026-04-22', frequency: 'once' }],
    from: today, to: '2026-05-31' });
  assert.equal(events.filter(e => e.date === '2026-04-25').length, 1);
  assert.equal(events.filter(e => e.date === '2026-05-25').length, 1);
  assert.equal(events.find(e => e.id === 'r').kind, 'reminder');
  const reminders = reminderSchedule({ ...base, preferences: { reminderDays: [4, 4, 0] } });
  assert.equal(reminders.filter(r => r.date === today).length, 1);
  const key = reminders[0].key;
  assert.equal(reminderSchedule({ ...base, preferences: { reminderDays: [4, 0], delivered: { [key]: today } } })[0].delivered, true);
  const future = reminderSchedule({ ...base, preferences: { reminderDays: [3] } }, today, 30);
  assert.ok(future.some(r => r.date === '2026-04-22'));
});

test('paid schedules remain in the monthly plan until linked to a recorded expense', () => {
  const paid = { ...payment, paid: { '2026-04-25': { amount: 100000 } } };
  const unlinked = safeToSpend({ ...base, payments: [paid] });
  assert.equal(unlinked.reserved, 0);
  assert.equal(unlinked.unrecordedPaid, 100000);
  assert.equal(unlinked.remaining, 250000);
  const linked = safeToSpend({ ...base, transactions: [...base.transactions, txn('rent-expense', today, 100000)],
    payments: [{ ...paid, paid: { '2026-04-25': { amount: 100000, transactionId: 'rent-expense' } } }] });
  assert.equal(linked.unrecordedPaid, 0);
  assert.equal(linked.remaining, 250000);
});

test('insights use comparable records and explain hypothetical savings and score', () => {
  const data = { ...base, transactions: [
    ...base.transactions, txn('a', '2026-04-02', 1000), txn('b', '2026-04-03', 1000),
    txn('c', '2026-04-04', 1000), txn('old1', '2026-03-04', 10000),
    txn('old2', '2026-02-04', 8000),
  ], preferences: { goals: [{ monthly: 10000, saved: 5000, contributions: [{ date: today, amount: 5000 }] }] } };
  const s = spendingInsights(data);
  assert.equal(s.spending, 103000);
  assert.equal(s.count, 4);
  assert.equal(s.comparisons[0].previous, 10000);
  assert.equal(s.leaks[0].potential, 600);
  assert.ok(s.score >= 0 && s.score <= 100);
  assert.ok(s.recommendations.length);
  assert.equal(spendingInsights({ today }).score, null);
  const snapshot = { currency: 'INR' };
  assert.match(answerFinancialQuestion('How much can I safe-to-spend today?', snapshot, 'en', base), /daily spending estimate/);
  assert.match(answerFinancialQuestion('Can I afford ₹300?', snapshot, 'en', base), /requires caution/);
});
