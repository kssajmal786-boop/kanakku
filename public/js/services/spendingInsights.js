import { localDay, monthBounds } from './budgetEngine.js';
import { ledgerRows, safeToSpend } from './financialPlanning.js';
import { knownParty } from './transactionParty.js';

const total = rows => rows.reduce((n, t) => n + t.amount, 0);
const previousMonth = (month, n) => {
  const date = new Date(month + '-01T00:00:00Z');
  date.setUTCMonth(date.getUTCMonth() - n);
  return date.toISOString().slice(0, 7);
};
const group = (rows, key) => {
  const map = new Map();
  for (const row of rows) {
    const name = key(row);
    const value = map.get(name) || { name, amount: 0, count: 0 };
    value.amount += row.amount;
    value.count++;
    map.set(name, value);
  }
  return [...map.values()].sort((a, b) => b.amount - a.amount);
};

export function spendingInsights(input = {}) {
  const { today = localDay(), currency = 'INR', transactions = [], preferences = {} } = input;
  const month = today.slice(0, 7);
  const elapsed = Number(today.slice(8, 10));
  const rows = ledgerRows(transactions, currency, today).filter(t => t.type === 'expense');
  const current = rows.filter(t => t.date.startsWith(month));
  const spending = total(current);
  const categories = group(current, t => t.category || 'other');
  const days = group(current, t => t.date);
  const weekly = group(current, t => String(Math.floor((Number(t.date.slice(8)) - 1) / 7) + 1))
    .sort((a, b) => Number(a.name) - Number(b.name));
  const history = Array.from({ length: 3 }, (_, i) => {
    const key = previousMonth(month, i + 1);
    const all = rows.filter(t => t.date.startsWith(key));
    const comparable = all.filter(t => Number(t.date.slice(8)) <= elapsed);
    return { month: key, amount: total(all), count: all.length, comparable: total(comparable),
      comparableRows: comparable };
  });
  const prior = history[0];
  const priorCategories = new Map(group(prior.comparableRows, t => t.category || 'other').map(c => [c.name, c.amount]));
  const allCategories = [...categories, ...[...priorCategories].filter(([name]) => !categories.some(c => c.name === name))
    .map(([name]) => ({ name, amount: 0, count: 0 }))];
  const comparisons = allCategories.map(c => {
    const before = priorCategories.get(c.name);
    const priorMonths = history.filter(h => h.count > 0);
    const average = priorMonths.length >= 2 ? Math.round(priorMonths.reduce((n, h) =>
      n + total(h.comparableRows.filter(t => (t.category || 'other') === c.name)), 0) / priorMonths.length) : null;
    return { ...c, previous: before ?? null, average, change: before > 0 ? c.amount - before : null,
      percent: before > 0 ? Math.round((c.amount - before) / before * 100) : null };
  });
  const merchants = group(current.filter(t => knownParty(t)), t => knownParty(t)).filter(m => m.count >= 3);
  const sortedAmounts = current.map(t => t.amount).sort((a, b) => a - b);
  const median = sortedAmounts.length ? sortedAmounts[Math.floor((sortedAmounts.length - 1) / 2)] : 0;
  const small = group(current.filter(t => t.amount <= median), t => t.category || 'other').filter(c => c.count >= 3);
  const leaks = small.map(c => ({ ...c, potential: Math.round(c.amount * .2) }));
  const weekend = current.filter(t => [0, 6].includes(new Date(t.date + 'T00:00:00Z').getUTCDay()));
  const guide = safeToSpend(input);
  const recommendations = [];
  for (const c of comparisons.filter(c => c.percent >= 25 && c.change > 0).slice(0, 3)) {
    recommendations.push({ pattern: c.name + ' spending rose ' + c.percent + '% against the same days last month.',
      why: 'Recorded spending in this category increased.',
      action: 'Review recent ' + c.name + ' purchases and consider a weekly limit.', amount: c.change });
  }
  for (const c of leaks.slice(0, 3)) {
    recommendations.push({ pattern: c.count + ' smaller ' + c.name + ' purchases were recorded.',
      why: 'Repeated purchases add up over the month.', action: 'If practical, try reducing this spending by 20%.',
      potential: c.potential });
  }
  const subscriptions = categories.find(c => c.name === 'subscription');
  if (subscriptions?.count >= 2) recommendations.push({
    pattern: subscriptions.count + ' subscription charges are recorded this month.',
    why: 'Recurring charges use part of the monthly plan.', action: 'Review the subscriptions you still use.',
    amount: subscriptions.amount });
  if (guide.alerts.some(a => a.kind === 'pace')) recommendations.push({
    pattern: 'Recorded spending is ahead of the planned pace.',
    why: 'The current rate could exceed the monthly plan.', action: 'Review upcoming bills and today’s spending limit.' });

  const factors = [];
  const factor = (name, fraction, detail) => factors.push({ name, points: Math.round(25 * Math.max(0, Math.min(1, fraction))), max: 25, detail });
  if (guide.spendingEnvelope !== null && guide.spendingEnvelope > 0) {
    factor('Budget adherence', spending <= guide.spendingEnvelope ? 1 : guide.spendingEnvelope / spending,
      'Compares recorded spending with the planned spending envelope.');
  }
  const monthlyGoal = (preferences.goals || []).reduce((n, g) => n + (g.monthly || 0), 0);
  const saved = (preferences.goals || []).flatMap(g => g.contributions || [])
    .filter(c => String(c.date).startsWith(month) && c.date <= today).reduce((n, c) => n + c.amount, 0);
  if (monthlyGoal > 0) factor('Savings progress', saved / (monthlyGoal * elapsed / monthBounds(month).days),
    'Compares recorded goal contributions with the elapsed share of the monthly goal.');
  const priorTotals = history.filter(h => h.count > 0).map(h => h.amount);
  if (priorTotals.length >= 2 && spending > 0) {
    const average = priorTotals.reduce((a, b) => a + b, 0) / priorTotals.length;
    const projected = spending / elapsed * monthBounds(month).days;
    factor('Spending stability', 1 - Math.abs(projected - average) / Math.max(projected, average),
      'Compares the projected month with the average of recorded prior months.');
  }
  if (guide.remaining !== null && guide.reserved > 0) {
    const covered = guide.mode === 'user-confirmed balance' ? guide.confirmed :
      Math.max(0, (guide.expected ?? guide.income) - guide.expenses);
    factor('Payment preparedness', covered / (guide.reserved + (guide.plannedSavings || 0) + guide.essentials),
      'Compares available planning funds with recorded commitments and savings.');
  }
  const score = factors.length >= 2 ? Math.round(factors.reduce((n, f) => n + f.points, 0) / (factors.length * 25) * 100) : null;
  return { month, spending, count: current.length, average: current.length ? Math.round(spending / current.length) : null,
    dailyAverage: Math.round(spending / elapsed), categories, days, weekly, history, comparisons,
    highestCategory: categories[0] || null, highestDay: days[0] || null, merchants, leaks,
    weekend: total(weekend), weekday: spending - total(weekend), recommendations, factors, score, saved, guide };
}
