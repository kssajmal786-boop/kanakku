import { getDB } from './db.js';
import { getAllTransactions } from './transactionStore.js';
import { paymentOccurrences, validDay, monthBounds } from './budgetEngine.js';

export async function getBudgetData(month, currency) {
  monthBounds(month);
  const db = getDB();
  const [plan, payments, transactions, preferences] = await Promise.all([
    db.budgetPlans.get(month + ':' + currency),
    db.upcomingPayments.toArray(),
    getAllTransactions(),
    db.budgetPreferences.get('dismissed:' + currency),
  ]);
  return { plan, payments: payments.filter(p => p.currency === currency), transactions,
    dismissed: preferences?.keys || [] };
}

export async function saveBudgetPlan(plan) {
  monthBounds(plan.month);
  const validAmount = value => value === null || (Number.isSafeInteger(value) && value >= 0);
  if (!validAmount(plan.expectedIncome) || !validAmount(plan.plannedSavings) ||
      (plan.monthlySpendingLimit !== undefined && !validAmount(plan.monthlySpendingLimit)) ||
      Object.values(plan.categoryLimits).some(value => !Number.isSafeInteger(value) || value <= 0)) {
    throw new Error('Invalid budget amount');
  }
  const db = getDB();
  const id = plan.month + ':' + plan.currency;
  return db.transaction('rw', db.budgetPlans, async () => {
    const old = await db.budgetPlans.get(id);
    return db.budgetPlans.put({ ...old, ...plan, id });
  });
}

export async function saveUpcomingPayment(payment) {
  if (!payment.title?.trim() || !Number.isSafeInteger(payment.amount) || payment.amount <= 0 ||
      !validDay(payment.dueDate) || !['once', 'weekly', 'monthly', 'yearly'].includes(payment.frequency) ||
      !Number.isInteger(payment.reminderDays) || payment.reminderDays < 0 || payment.reminderDays > 365) {
    throw new Error('Invalid upcoming payment');
  }
  const db = getDB();
  return db.transaction('rw', db.upcomingPayments, async () => {
    const existing = payment.id ? await db.upcomingPayments.get(payment.id) : null;
    const id = payment.id || 'payment_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
    await db.upcomingPayments.put({ ...existing, ...payment, id, paid: existing?.paid || {} });
    return id;
  });
}

export async function archiveUpcomingPayment(id) {
  const db = getDB();
  return db.upcomingPayments.update(id, { archivedAt: new Date().toISOString(), active: false });
}

export async function setPaymentPaid(id, date, transactionId = null, undo = false) {
  if (!validDay(date)) throw new Error('Invalid date');
  const db = getDB();
  return db.transaction('rw', db.upcomingPayments, db.transactions, db.budgetPreferences, async () => {
    const payment = await db.upcomingPayments.get(id);
    if (!payment) throw new Error('Payment not found');
    const paid = { ...payment.paid };
    if (undo) {
      delete paid[date];
    } else {
      const occurrence = paymentOccurrences([payment], date, date)[0];
      if (!occurrence || occurrence.isPaid) throw new Error('Payment is unavailable');
      if (transactionId) {
        const transaction = await db.transactions.get(transactionId);
        const all = await db.upcomingPayments.toArray();
        const loanPaid = (await db.budgetPreferences.get('planning:' + payment.currency))?.value?.loanPaid || {};
        const alreadyLinked = all.some(p => Object.values(p.paid || {}).some(entry => entry.transactionId === transactionId)) ||
          Object.values(loanPaid).some(entry => entry.transactionId === transactionId);
        if (!transaction || transaction.deletedAt || transaction.type !== 'expense' ||
            transaction.amount !== payment.amount || (transaction.currency || 'INR') !== payment.currency ||
            String(transaction.date).slice(0, 7) !== date.slice(0, 7) || alreadyLinked) {
          throw new Error('Transaction cannot be linked to this payment');
        }
      }
      // Keep a snapshot so later schedule edits do not rewrite paid history.
      paid[date] = { title: payment.title, amount: payment.amount, category: payment.category,
        transactionId, paidAt: new Date().toISOString() };
    }
    await db.upcomingPayments.update(id, { paid });
  });
}

export async function dismissSuggestion(currency, key) {
  const db = getDB();
  const id = 'dismissed:' + currency;
  return db.transaction('rw', db.budgetPreferences, async () => {
    const previous = await db.budgetPreferences.get(id);
    await db.budgetPreferences.put({ id, keys: [...new Set([...(previous?.keys || []), key])] });
  });
}
