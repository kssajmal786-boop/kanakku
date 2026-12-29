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

test('dashboard uses received salary, today spending and reserved bills for the daily guide', () => {
  const d = buildFinancialOverview({
    today: '2026-03-10',
    plan: { expectedIncome: 9000000, plannedSavings: 100000 },
    transactions: [
      transaction('salary', 'income', 3000000, '2026-03-01', { category: 'salary' }),
      transaction('other', 'income', 100000, '2026-03-05', { category: 'gift' }),
      transaction('today', 'expense', 50000, '2026-03-10'),
      transaction('paid', 'expense', 20000, '2026-03-03'),
      transaction('future', 'expense', 90000, '2026-03-11'),
      transaction('foreign', 'expense', 10000, '2026-03-10', { currency: 'USD' })
    ],
    payments: [
      { id: 'sub', title: 'Music', category: 'subscription', amount: 20000, currency: 'INR',
        dueDate: '2026-03-03', frequency: 'monthly', paid: { '2026-03-03': { transactionId: 'paid' } } },
      { id: 'rent', title: 'Rent', amount: 300000, currency: 'INR',
        dueDate: '2026-03-12', frequency: 'monthly' }
    ]
  });
  assert.equal(d.salaryReceived, 3000000);
  assert.equal(d.todayExpenses, 50000);
  assert.equal(d.netCashFlow, 3030000);
  assert.equal(d.spendingGuide.reservedBills, 300000);
  assert.equal(d.spendingGuide.dailyLimit, Math.floor((3030000 - 300000 - 100000 + 50000) / 22));
  assert.equal(d.spendingGuide.leftToday, d.spendingGuide.dailyLimit - 50000);
  assert.equal(d.subscriptions[0].nextDate, '2026-04-03');
});

test('daily guide waits for received income and ignores inactive subscriptions', () => {
  const d = buildFinancialOverview({
    today: '2026-03-10', plan: { expectedIncome: 100000, plannedSavings: 0 },
    payments: [{ id: 'paused', title: 'Video', category: 'subscription', active: false,
      amount: 1000, dueDate: '2026-03-12', frequency: 'monthly' }]
  });
  assert.equal(d.spendingGuide.dailyLimit, null);
  assert.equal(d.spendingGuide.leftToday, null);
  assert.deepEqual(d.subscriptions, []);
});

test('subscription charges show the latest recorded charge without duplicating schedules', () => {
  const d = buildFinancialOverview({
    today: '2026-03-10',
    payments: [{ id: 'music', title: 'Music', category: 'subscription', amount: 1000,
      dueDate: '2026-03-12', frequency: 'monthly' }],
    transactions: [
      transaction('music', 'expense', 1000, '2026-03-01', { category: 'subscription', merchant: 'Music' }),
      transaction('old', 'expense', 2000, '2026-02-10', { category: 'subscription', merchant: 'Video' }),
      transaction('new', 'expense', 2500, '2026-03-10', { category: 'subscription', merchant: 'Video' })
    ]
  });
  assert.deepEqual(d.subscriptionCharges, [{ title: 'Video', amount: 2500, date: '2026-03-10' }]);
});
