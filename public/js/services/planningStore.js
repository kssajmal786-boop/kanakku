import { getDB } from './db.js';
import { getBudgetData, saveBudgetPlan } from './budgetStore.js';
import { getLoans } from './loanStore.js';
import { localDay, validDay } from './budgetEngine.js';

const prefId = currency => 'planning:' + currency;
const validAmount = n => Number.isSafeInteger(n) && n >= 0;
const frequencies = ['once', 'weekly', 'monthly', 'yearly'];
const id = prefix => prefix + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);

export async function getPlanningData(currency, today = localDay()) {
  const db = getDB();
  const [budget, loans, items, record] = await Promise.all([
    getBudgetData(today.slice(0, 7), currency), getLoans(currency),
    db.calendarItems.where('currency').equals(currency).toArray(), db.budgetPreferences.get(prefId(currency))
  ]);
  return { ...budget, loans, items, currency, today, preferences: record?.value || {},
    loanPaid: record?.value?.loanPaid || {} };
}

async function updatePreferences(currency, change) {
  const db = getDB();
  return db.transaction('rw', db.budgetPreferences, async () => {
    const key = prefId(currency);
    const previous = (await db.budgetPreferences.get(key))?.value || {};
    await db.budgetPreferences.put({ id: key, value: change(previous) });
  });
}

export async function savePlanningSettings(currency, settings) {
  const { essentialReserve, confirmedBalance, balanceDate, reminderDays, balanceLedgerSnapshot } = settings;
  if (!validAmount(essentialReserve) || (confirmedBalance !== null &&
      (!validAmount(confirmedBalance) || !validDay(balanceDate))) ||
      !Array.isArray(reminderDays) || reminderDays.some(n => !Number.isInteger(n) || n < 0 || n > 365))
    throw new Error('Invalid planning settings');
  return updatePreferences(currency, p => ({ ...p, essentialReserve, confirmedBalance, balanceDate,
    balanceLedgerSnapshot: balanceLedgerSnapshot ?? p.balanceLedgerSnapshot ?? null,
    reminderDays: [...new Set(reminderDays)].sort((a, b) => b - a) }));
}

export async function saveGoal(currency, goal) {
  if (!goal.name?.trim() || !validAmount(goal.target) || !goal.target ||
      !validAmount(goal.monthly) || !validAmount(goal.saved)) throw new Error('Invalid savings goal');
  return updatePreferences(currency, p => {
    const goals = p.goals || [];
    const old = goals.find(g => g.id === goal.id);
    const next = { ...old, ...goal, id: goal.id || id('goal'), contributions: old?.contributions || [] };
    return { ...p, goals: [...goals.filter(g => g.id !== next.id), next] };
  });
}

export async function recordGoalContribution(currency, goalId, amount, date = localDay()) {
  if (!validAmount(amount) || !amount || !validDay(date) || date > localDay()) throw new Error('Invalid contribution');
  return updatePreferences(currency, p => {
    if (!(p.goals || []).some(g => g.id === goalId)) throw new Error('Goal not found');
    return { ...p, goals: p.goals.map(g => g.id === goalId ? { ...g, saved: g.saved + amount,
      contributions: [...(g.contributions || []), { id: id('contribution'), amount, date }] } : g) };
  });
}

export async function saveCalendarItem(item) {
  if (!item.title?.trim() || !validAmount(item.amount) || !validDay(item.dueDate) ||
      !frequencies.includes(item.frequency) || !['income', 'reminder'].includes(item.kind) || !item.currency)
    throw new Error('Invalid calendar event');
  const db = getDB();
  const old = item.id ? await db.calendarItems.get(item.id) : null;
  const next = { ...old, ...item, id: item.id || id('calendar'), paid: old?.paid || {} };
  await db.calendarItems.put(next);
  return next.id;
}

export async function archiveCalendarItem(itemId) {
  await getDB().calendarItems.update(itemId, { active: false, archivedAt: new Date().toISOString() });
}

export async function markCalendarItem(itemId, date, undo = false) {
  if (!validDay(date)) throw new Error('Invalid date');
  const db = getDB();
  return db.transaction('rw', db.calendarItems, async () => {
    const item = await db.calendarItems.get(itemId);
    if (!item) throw new Error('Event not found');
    const paid = { ...item.paid };
    if (undo) delete paid[date];
    else paid[date] = { title: item.title, amount: item.amount, category: item.category, paidAt: new Date().toISOString() };
    await db.calendarItems.update(itemId, { paid });
  });
}

export async function markLoanOccurrence(currency, event, undo = false, transactionId = null) {
  if (!event.loanId || !validDay(event.date)) throw new Error('Invalid loan occurrence');
  const db = getDB();
  return db.transaction('rw', db.budgetPreferences, db.transactions, db.upcomingPayments, async () => {
    const p = (await db.budgetPreferences.get(prefId(currency)))?.value || {};
    const loanPaid = { ...p.loanPaid };
    const key = event.loanId + '|' + event.date;
    if (undo) delete loanPaid[key];
    else {
      if (transactionId) {
        const t = await db.transactions.get(transactionId);
        const payments = await db.upcomingPayments.toArray();
        if (!t || t.deletedAt || t.type !== 'expense' || t.amount !== event.amount ||
            (t.currency || 'INR') !== currency || String(t.date).slice(0, 7) !== event.date.slice(0, 7) ||
            payments.some(p => Object.values(p.paid || {}).some(v => v.transactionId === transactionId)) ||
            Object.values(loanPaid).some(v => v.transactionId === transactionId))
          throw new Error('Transaction cannot be linked to this payment');
      }
      loanPaid[key] = { title: event.title, amount: event.amount, category: 'loan', transactionId,
        paidAt: new Date().toISOString() };
    }
    await db.budgetPreferences.put({ id: prefId(currency), value: { ...p, loanPaid } });
  });
}

export async function markRemindersDisplayed(currency, keys, today) {
  return updatePreferences(currency, p => {
    const delivered = { ...p.delivered };
    keys.forEach(key => { if (!delivered[key]) delivered[key] = today; });
    return { ...p, delivered };
  });
}

export { saveBudgetPlan };
