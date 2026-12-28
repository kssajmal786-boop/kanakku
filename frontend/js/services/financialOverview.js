import { calculateBudget, localDay, monthBounds, paymentOccurrences } from './budgetEngine.js';
import { calculateLoan } from './loanEngine.js';
import { getBudgetData } from './budgetStore.js';
import { getLoans } from './loanStore.js';

function shiftDay(day, offset) {
  const date = new Date(day + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

function shiftMonth(month, offset) {
  const date = new Date(month + '-01T00:00:00Z');
  date.setUTCMonth(date.getUTCMonth() + offset);
  return date.toISOString().slice(0, 7);
}

// All monetary values in this snapshot remain in integer minor units.
export function buildFinancialOverview({ today = localDay(), currency = 'INR', plan,
  payments = [], transactions = [], loans = [] } = {}) {
  const month = today.slice(0, 7);
  const { end } = monthBounds(month);
  const ledger = transactions.filter(t => !t.deletedAt && (t.currency || 'INR') === currency &&
    Number.isSafeInteger(t.amount) && t.amount >= 0 && /^\d{4}-\d{2}-\d{2}/.test(String(t.date || '')));
  const current = ledger.filter(t => String(t.date).slice(0, 7) === month && String(t.date).slice(0, 10) <= today);
  const income = current.filter(t => t.type === 'income').reduce((sum, t) => sum + t.amount, 0);
  const expenses = current.filter(t => t.type === 'expense').reduce((sum, t) => sum + t.amount, 0);
  const categoryTotals = new Map();
  for (const t of current.filter(t => t.type === 'expense')) {
    const category = t.category || 'other';
    categoryTotals.set(category, (categoryTotals.get(category) || 0) + t.amount);
  }
  const categories = [...categoryTotals].map(([name, amount]) => ({ name, amount }))
    .sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
  const trend = Array.from({ length: 6 }, (_, i) => {
    const key = shiftMonth(month, i - 5);
    const rows = ledger.filter(t => String(t.date).slice(0, 7) === key && String(t.date).slice(0, 10) <= today);
    return { month: key, expenses: rows.filter(t => t.type === 'expense').reduce((sum, t) => sum + t.amount, 0) };
  });
  const budget = calculateBudget({ month, currency, plan, payments,
    transactions: ledger.filter(t => String(t.date).slice(0, 10) <= today), today });
  const horizon = shiftDay(today, 6);
  const upcoming = paymentOccurrences(payments.filter(p => (p.currency || 'INR') === currency), today, horizon)
    .filter(p => !p.isPaid).map(p => ({ id: p.id, title: p.title, date: p.date, amount: p.amount }));
  const monthUpcoming = budget.occurrences.filter(p => !p.isPaid && p.date >= today && p.date <= end);
  const loanSummary = loans.filter(l => !l.archivedAt && (l.currency || 'INR') === currency).map(loan => {
    let estimate = null;
    try { estimate = calculateLoan(loan); } catch { /* An incomplete legacy plan has no estimate. */ }
    return { id: loan.id, lender: loan.lender, outstanding: loan.outstanding,
      nextDate: loan.nextDate, remainingInterest: estimate?.totalInterest ?? null,
      status: estimate?.status || 'unavailable' };
  });
  return { today, month, currency, income, expenses, netCashFlow: income - expenses,
    plannedSavings: Number.isSafeInteger(plan?.plannedSavings) ? plan.plannedSavings : null,
    remaining: budget.remaining, daily: budget.daily, disposable: budget.disposable,
    paceAhead: budget.paceAhead, limits: budget.limits, categories, trend, upcoming,
    upcomingThisMonth: monthUpcoming.reduce((sum, p) => sum + p.amount, 0), loans: loanSummary,
    loanOutstanding: loanSummary.reduce((sum, l) => sum + l.outstanding, 0),
    recent: [...ledger].sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 6) };
}

export async function getFinancialOverview(currency = 'INR', today = localDay()) {
  const [data, loans] = await Promise.all([getBudgetData(today.slice(0, 7), currency), getLoans(currency)]);
  return buildFinancialOverview({ ...data, loans, currency, today });
}
