import { calculateBudget, localDay, monthBounds, paymentOccurrences, validDay } from './budgetEngine.js';
import { calculateLoan } from './loanEngine.js';
import { getBudgetData } from './budgetStore.js';
import { getLoans } from './loanStore.js';
import { reconcileImportedSubscriptions } from './subscriptionImports.js';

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

function ledgerDay(value) {
  const text = String(value || '');
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return validDay(text) ? text : null;
  if (!/^\d{4}-\d{2}-\d{2}T/.test(text)) return null;
  const date = new Date(text);
  return Number.isNaN(date.getTime()) ? null : localDay(date);
}

// All monetary values in this snapshot remain in integer minor units.
export function buildFinancialOverview({ today = localDay(), currency = 'INR', plan,
  payments = [], transactions = [], loans = [] } = {}) {
  const month = today.slice(0, 7);
  const { end } = monthBounds(month);
  const ledger = transactions.filter(t => !t.deletedAt && (t.currency || 'INR') === currency &&
    Number.isSafeInteger(t.amount) && t.amount >= 0)
    .map(t => ({ ...t, originalDate: t.date, date: ledgerDay(t.date) })).filter(t => t.date);
  const current = ledger.filter(t => String(t.date).slice(0, 7) === month && String(t.date).slice(0, 10) <= today);
  const income = current.filter(t => t.type === 'income').reduce((sum, t) => sum + t.amount, 0);
  const expenses = current.filter(t => t.type === 'expense').reduce((sum, t) => sum + t.amount, 0);
  const salaryReceived = current.filter(t => t.type === 'income' && t.category === 'salary')
    .reduce((sum, t) => sum + t.amount, 0);
  const todayExpenses = current.filter(t => t.type === 'expense' && String(t.date).slice(0, 10) === today)
    .reduce((sum, t) => sum + t.amount, 0);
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
  // Scheduled amounts already linked to recorded expenses are included in the ledger.
  const recordedExpenseIds = new Set(current.filter(t => t.type === 'expense').map(t => t.id));
  const reservedBills = budget.occurrences.filter(p => !p.isPaid || !recordedExpenseIds.has(p.transactionId))
    .reduce((sum, p) => sum + p.amount, 0);
  const plannedSavings = Number.isSafeInteger(plan?.plannedSavings) ? plan.plannedSavings : null;
  const availableAfterReserves = income - expenses - reservedBills - (plannedSavings ?? 0);
  const hasIncome = current.some(t => t.type === 'income');
  const dailyLimit = hasIncome && budget.daysLeft > 0
    ? Math.floor(Math.max(0, availableAfterReserves + todayExpenses) / budget.daysLeft) : null;
  const subscriptions = payments.filter(p => (p.currency || 'INR') === currency && p.category === 'subscription'
    && p.active !== false && !p.archivedAt).map(p => {
    const next = paymentOccurrences([p], today, shiftDay(today, 366)).find(o => !o.isPaid);
    const linked = new Set(Object.values(p.paid || {}).map(entry => entry.transactionId).filter(Boolean));
    const last = ledger.filter(t => t.type === 'expense' && linked.has(t.id) && t.date <= today)
      .sort((a, b) => b.date.localeCompare(a.date))[0];
    return { id: p.id, title: p.title, amount: p.amount, frequency: p.frequency, nextDate: next?.date ?? null,
      lastCharge: last ? { date: last.date, amount: last.amount } : null };
  });
  const normalizeName = value => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const scheduledNames = new Set(subscriptions.map(p => normalizeName(p.title)));
  const chargeNames = new Set();
  const subscriptionCharges = [...ledger].filter(t => t.type === 'expense' && t.category === 'subscription' && t.date <= today)
    .sort((a, b) => b.date.localeCompare(a.date) || String(b.originalDate).localeCompare(String(a.originalDate)))
    .filter(t => {
      const name = normalizeName(t.merchant || t.description);
      if (!name || scheduledNames.has(name) || chargeNames.has(name)) return false;
      chargeNames.add(name);
      return true;
    }).slice(0, 4).map(t => ({ title: t.merchant || t.description, amount: t.amount, date: t.date }));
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
  return { today, month, currency, income, expenses, salaryReceived, todayExpenses, netCashFlow: income - expenses,
    plannedSavings, subscriptions, subscriptionCharges, spendingGuide: { dailyLimit, reservedBills, availableAfterReserves,
      leftToday: dailyLimit === null ? null : Math.max(0, dailyLimit - todayExpenses), daysLeft: budget.daysLeft },
    remaining: budget.remaining, daily: budget.daily, disposable: budget.disposable,
    paceAhead: budget.paceAhead, limits: budget.limits, categories, trend, upcoming,
    upcomingThisMonth: monthUpcoming.reduce((sum, p) => sum + p.amount, 0), loans: loanSummary,
    loanOutstanding: loanSummary.reduce((sum, l) => sum + l.outstanding, 0),
    recent: [...ledger].sort((a, b) => String(b.date).localeCompare(String(a.date)) ||
      String(b.originalDate).localeCompare(String(a.originalDate))).slice(0, 6) };
}

export async function getFinancialOverview(currency = 'INR', today = localDay()) {
  await reconcileImportedSubscriptions();
  const [data, loans] = await Promise.all([getBudgetData(today.slice(0, 7), currency), getLoans(currency)]);
  return buildFinancialOverview({ ...data, loans, currency, today });
}
