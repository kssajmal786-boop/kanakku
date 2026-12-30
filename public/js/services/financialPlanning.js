import { localDay, monthBounds, paymentOccurrences, validDay } from './budgetEngine.js';
import { knownParty } from './transactionParty.js';
import { calculateLoan } from './loanEngine.js';

const DAY = 86400000;
export const dayOffset = (day, offset) => new Date(Date.parse(day + 'T00:00:00Z') + offset * DAY).toISOString().slice(0, 10);
const distance = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / DAY);
const sum = rows => rows.reduce((n, r) => n + r.amount, 0);
const validAmount = n => Number.isSafeInteger(n) && n >= 0;
const norm = s => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));

export function ledgerRows(transactions, currency, today) {
  return transactions.filter(t => !t.deletedAt && (t.currency || 'INR') === currency &&
    validAmount(t.amount) && validDay(String(t.date || '').slice(0, 10)) &&
    String(t.date).slice(0, 10) <= today && ['income', 'expense'].includes(t.type))
    .map(t => ({ ...t, date: String(t.date).slice(0, 10) }));
}

export function balanceLedgerSnapshot(transactions, currency, today) {
  return JSON.stringify(ledgerRows(transactions, currency, today)
    .map(t => [t.id, t.date, t.type, t.amount]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
}

// Existing payment schedules remain the source of recurring expenses.
// Loans are projected from their next scheduled installment.
export function calendarEvents({ payments = [], loans = [], items = [], loanPaid = {},
  transactions = [], currency = 'INR', from, to, today = localDay() }) {
  if (!validDay(from) || !validDay(to) || from > to) return [];
  const schedules = payments.filter(p => (p.currency || 'INR') === currency);
  const events = paymentOccurrences(schedules, from, to).map(p => ({ ...p,
    key: 'payment:' + p.id + ':' + p.date, kind: 'payment',
    status: p.isPaid ? 'paid' : p.date < today ? 'overdue' : 'upcoming' }));
  const extras = items.filter(p => (p.currency || 'INR') === currency);
  events.push(...paymentOccurrences(extras, from, to).map(p => ({ ...p,
    key: 'item:' + p.id + ':' + p.date, kind: p.kind || 'reminder',
    status: p.isPaid ? 'paid' : p.date < today ? 'overdue' : 'upcoming' })));
  for (const loan of loans.filter(l => !l.archivedAt && (l.currency || 'INR') === currency)) {
    if (!validDay(loan.nextDate) || !['weekly', 'monthly', 'yearly'].includes(loan.frequency)) continue;
    const paid = Object.fromEntries(Object.entries(loanPaid).filter(([key]) => key.startsWith(loan.id + '|'))
      .map(([key, value]) => [key.slice(loan.id.length + 1), value]));
    let schedule;
    try { schedule = calculateLoan(loan).schedule; } catch { schedule = loan.outstanding ? null : []; }
    const template = { id: loan.id, title: loan.lender, category: 'loan',
      amount: loan.installment || 0, dueDate: loan.nextDate, frequency: loan.frequency, paid };
    const projected = schedule ? [
      ...paymentOccurrences([{ ...template, active: false }], from, to),
      ...schedule.filter(p => p.date >= from && p.date <= to && !paid[p.date])
        .map(p => ({ ...template, date: p.date, amount: p.payment, isPaid: false }))
    ] : validAmount(loan.installment) && loan.installment
      ? paymentOccurrences([template], from, to) : [];
    for (const p of projected) {
      // An explicitly linked schedule represents this installment already.
      const matching = events.filter(e => e.kind === 'payment' && e.date === p.date &&
        (e.loanId === loan.id || (!e.loanId && e.category === 'loan' && e.amount === p.amount &&
          norm(e.title) === norm(loan.lender))));
      if (matching.length === 1) continue;
      events.push({ ...p, key: 'loan:' + loan.id + ':' + p.date, kind: 'loan', loanId: loan.id,
        status: p.isPaid ? 'paid' : p.date < today ? 'overdue' : 'upcoming' });
    }
  }
  const linked = new Set(events.filter(e => e.transactionId).map(e => e.transactionId));
  for (const t of ledgerRows(transactions, currency, today).filter(t => t.date >= from && t.date <= to && !linked.has(t.id))) {
    events.push({ key: 'ledger:' + t.id, id: t.id, kind: 'ledger', date: t.date, amount: t.amount,
      title: knownParty(t) || (t.type === 'income' ? 'Recorded income' : 'Recorded expense'),
      category: t.category || (t.type === 'income' ? 'income' : 'other'), status: 'paid',
      type: t.type, currency });
  }
  return events.sort((a, b) => a.date.localeCompare(b.date) || String(a.title).localeCompare(String(b.title)));
}

export function safeToSpend({ today = localDay(), currency = 'INR', plan, payments = [], loans = [],
  items = [], loanPaid = {}, transactions = [], preferences = {} }) {
  const month = today.slice(0, 7);
  const { end, days } = monthBounds(month);
  const daysLeft = distance(today, end) + 1;
  const rows = ledgerRows(transactions, currency, today).filter(t => t.date.slice(0, 7) === month);
  const income = sum(rows.filter(t => t.type === 'income'));
  const expenses = sum(rows.filter(t => t.type === 'expense'));
  const expected = validAmount(plan?.expectedIncome) ? plan.expectedIncome : null;
  const savings = validAmount(plan?.plannedSavings) ? plan.plannedSavings : null;
  const goals = sum((preferences.goals || []).map(g => ({ amount: validAmount(g.monthly) ? g.monthly : 0 })));
  // Goal contributions are part of the savings target, not an additional charge.
  const reservedSavings = savings === null && !goals ? null : Math.max(savings || 0, goals);
  const essentials = validAmount(preferences.essentialReserve) ? preferences.essentialReserve : 0;
  const events = calendarEvents({ payments, loans, items, loanPaid, transactions: [], currency,
    from: month + '-01', to: end, today });
  const commitments = events.filter(e => ['payment', 'loan'].includes(e.kind) && e.status !== 'paid');
  const reserved = sum(commitments);
  // Paid schedules without a recorded expense still consume the monthly plan.
  const expenseIds = new Set(rows.filter(t => t.type === 'expense').map(t => t.id));
  const unrecordedPaid = sum(events.filter(e => ['payment', 'loan'].includes(e.kind) &&
    e.status === 'paid' && !expenseIds.has(e.transactionId)));
  const confirmed = preferences.balanceDate === today && validAmount(preferences.confirmedBalance) &&
    preferences.balanceLedgerSnapshot === balanceLedgerSnapshot(transactions, currency, today)
    ? preferences.confirmedBalance : null;
  const baseline = expected === null ? (income > 0 ? income : null) : Math.max(expected, income);
  const remainingIncome = expected === null ? 0 : Math.max(0, expected - income);
  const deductions = reserved + (reservedSavings || 0) + essentials;
  let planning = confirmed !== null ? confirmed + remainingIncome - deductions
    : baseline === null ? null : baseline - expenses - unrecordedPaid - deductions;
  const monthlySpendingLimit = validAmount(plan?.monthlySpendingLimit) ? plan.monthlySpendingLimit : null;
  if (monthlySpendingLimit !== null) {
    const cap = monthlySpendingLimit - expenses - unrecordedPaid - reserved - essentials;
    planning = planning === null ? cap : Math.min(planning, cap);
  }
  const remaining = planning === null ? null : Math.max(0, planning);
  // Unreceived income cannot increase the amount available to spend today.
  const cashCap = confirmed === null ? remaining : Math.max(0, confirmed - deductions);
  const daily = remaining === null ? null : Math.floor(Math.min(remaining, cashCap) / daysLeft);
  const weekDays = Math.min(7, daysLeft);
  const incomeEnvelope = baseline === null ? null : Math.max(0, baseline - (reservedSavings || 0) - reserved - unrecordedPaid - essentials);
  const limitEnvelope = monthlySpendingLimit === null ? null : Math.max(0, monthlySpendingLimit - reserved - unrecordedPaid - essentials);
  const spendingEnvelope = incomeEnvelope === null ? limitEnvelope : limitEnvelope === null ? incomeEnvelope : Math.min(incomeEnvelope, limitEnvelope);
  const elapsed = days - daysLeft + 1;
  const usage = spendingEnvelope ? expenses / spendingEnvelope : null;
  const alerts = [];
  if (usage !== null && usage >= 0.75) alerts.push({ kind: usage > 1 ? 'exceeded' : usage >= .9 ? '90%' : '75%', ratio: usage });
  if (spendingEnvelope === 0 && expenses > 0) alerts.push({ kind: 'exceeded' });
  if (spendingEnvelope !== null && expenses > spendingEnvelope * elapsed / days)
    alerts.push({ kind: 'pace', projected: Math.round(expenses / elapsed * days), budget: spendingEnvelope });
  if (reserved > 0) alerts.push({ kind: 'bills', amount: reserved, count: commitments.length });
  return { today, currency, income, expenses, expected, monthlySpendingLimit, plannedSavings: reservedSavings, essentials, reserved,
    commitments, unrecordedPaid, daysLeft, daily, weekly: daily === null ? null : daily * weekDays,
    remaining, mode: confirmed === null ? 'budget estimate' : 'user-confirmed balance', confirmed,
    remainingIncome, spendingEnvelope, usage, dailyAverage: Math.round(expenses / elapsed),
    projectedSpending: Math.round(expenses / elapsed * days), alerts };
}

export function checkAffordability(amount, guide) {
  if (!Number.isSafeInteger(amount) || amount <= 0 || !guide || guide.remaining === null)
    return { level: 'unknown', reason: 'Set a budget or record income first.' };
  if (amount > guide.remaining) return { level: 'not recommended', reason: 'The purchase exceeds the remaining planning amount.' };
  if (guide.confirmed !== null && amount > Math.max(0, guide.confirmed - guide.reserved - (guide.plannedSavings || 0) - guide.essentials))
    return { level: 'could affect commitments', reason: 'The purchase would use money reserved for bills or savings.' };
  if (amount > guide.daily) return { level: 'requires caution', reason: 'The purchase exceeds today’s suggested limit and reduces the rest-of-month plan.' };
  return { level: 'comfortable within budget', reason: 'The purchase fits today’s suggested limit after the recorded reservations.' };
}

export function reminderSchedule(data, today = data.today || localDay(), daysAhead = 0) {
  const offsets = data.preferences?.reminderDays || [7, 3, 1, 0];
  const horizon = Math.max(0, ...offsets, ...[...(data.items || []), ...(data.payments || [])].map(p =>
    validDay(p.reminderDate) && validDay(p.dueDate) ? Math.max(0, distance(p.reminderDate, p.dueDate)) : 0));
  const events = calendarEvents({ ...data, from: today, to: dayOffset(today, Math.min(730, horizon + daysAhead)), today });
  const reminders = new Map();
  for (const event of events.filter(e => e.status === 'upcoming' && e.kind !== 'ledger')) {
    const custom = validDay(event.reminderDate) && validDay(event.dueDate)
      ? distance(event.reminderDate, event.dueDate) : -1;
    const days = [...offsets, ...(custom >= 0 && custom <= 365 ? [custom] : [])];
    for (const offset of days) {
      const date = dayOffset(event.date, -offset);
      if (date < today || date > dayOffset(today, daysAhead)) continue;
      const key = event.key + '|reminder:' + date;
      reminders.set(key, { key, date, event, delivered: !!data.preferences?.delivered?.[key] });
    }
  }
  return [...reminders.values()].sort((a, b) => a.date.localeCompare(b.date));
}
