import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFinancialOverview } from '../js/services/financialOverview.js';
import { answerFinancialQuestion } from '../js/services/financialAnswers.js';

const transaction = (id, type, amount, date, extra = {}) => ({
  id, type, amount, date, currency: 'INR', category: 'food', ...extra
});
const fixture = () => buildFinancialOverview({
  today: '2026-03-10', currency: 'INR',
  plan: { expectedIncome: 3000000, plannedSavings: 500000, categoryLimits: { food: 400000 } },
  payments: [{ id: 'rent', title: 'Rent', amount: 300000, currency: 'INR',
    dueDate: '2026-03-12', frequency: 'monthly', active: true }],
  transactions: [
    transaction('income', 'income', 3000000, '2026-03-01'),
    transaction('food', 'expense', 150000, '2026-03-09'),
    transaction('feb', 'expense', 200000, '2026-02-10'),
    transaction('other', 'expense', 900000, '2026-03-09', { currency: 'USD' }),
    transaction('future', 'expense', 100000, '2026-03-20'),
    transaction('deleted', 'expense', 100000, '2026-03-09', { deletedAt: 'yes' })
  ],
  loans: [{ id: 'loan', lender: 'Bank', currency: 'INR', original: 100000, outstanding: 100000,
    annualRate: 0, tenureMonths: 2, startDate: '2026-01-01', nextDate: '2026-03-01',
    frequency: 'monthly', method: 'reducing', installment: 100000 }]
});

test('monthly overview combines actuals, plan, schedules, trend and loans in one currency', () => {
  const d = fixture();
  assert.equal(d.income, 3000000);
  assert.equal(d.expenses, 150000);
  assert.equal(d.netCashFlow, 2850000);
  assert.equal(d.remaining, 2050000);
  assert.equal(d.daily, Math.floor(2050000 / 22));
  assert.equal(d.upcoming[0].title, 'Rent');
  assert.equal(d.trend.at(-2).expenses, 200000);
  assert.equal(d.loanOutstanding, 100000);
  assert.equal(d.loans[0].remainingInterest, 0);
  assert.equal(d.categories[0].name, 'food');
});

test('missing plans remain unknown and answers use actual data', () => {
  const d = buildFinancialOverview({ today: '2026-03-10' });
  assert.equal(d.remaining, null);
  assert.match(answerFinancialQuestion('Can I afford to buy something for ₹3,000?', d), /Set your monthly income/);
  const f = fixture();
  assert.match(answerFinancialQuestion('How much did I spend this month?', f), /1,500/);
  assert.match(answerFinancialQuestion('Where am I spending the most?', f), /food/);
  assert.match(answerFinancialQuestion('What bills are coming next week?', f), /Rent/);
  assert.match(answerFinancialQuestion('Can I afford to buy something for ₹3,000?', f), /leave/);
  assert.match(answerFinancialQuestion('How can I save ₹8,000 next month?', f), /3,000/);
  assert.match(answerFinancialQuestion('How much interest am I paying on my loan?', f), /Bank/);
  assert.match(answerFinancialQuestion('evlo selavu this month', f), /Indha month/);
  assert.match(answerFinancialQuestion('இந்த மாத செலவு எவ்வளவு', f), /இந்த மாதம்/);
  assert.equal(answerFinancialQuestion('Add an expense for ₹200', f), null);
  assert.match(answerFinancialQuestion('Can I afford to buy for $20?', f), /no exchange rate/);
  assert.match(answerFinancialQuestion('What is EMI?', f), /scheduled loan payment/);
});
