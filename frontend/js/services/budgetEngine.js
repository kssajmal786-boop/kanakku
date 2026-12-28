// Budget amounts are integer minor units, matching the transaction ledger.
const DAY = 86400000;

export function parseAmount(value) {
  const text = String(value ?? '').trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return null;
  const [whole, fraction = ''] = text.split('.');
  const amount = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(amount) ? amount : null;
}

export function localDay(date = new Date()) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')].join('-');
}

export function validDay(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const date = new Date(day + 'T00:00:00Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === day;
}

function utcDay(date) { return date.toISOString().slice(0, 10); }
function dayNumber(day) { return new Date(day + 'T00:00:00Z').getTime() / DAY; }

export function monthBounds(month) {
  if (!/^\d{4}-\d{2}$/.test(month) || !validDay(month + '-01')) throw new Error('Invalid month');
  const start = month + '-01';
  const end = new Date(start + 'T00:00:00Z');
  end.setUTCMonth(end.getUTCMonth() + 1, 0);
  return { start, end: utcDay(end), days: end.getUTCDate() };
}

// Always calculate from the original date so a January 31 schedule returns
// to March 31 after February's shorter month.
export function occurrenceDate(anchor, frequency, index) {
  if (!validDay(anchor) || !Number.isSafeInteger(index) || index < 0) return null;
  if (frequency === 'once') return index === 0 ? anchor : null;
  if (frequency === 'weekly') return utcDay(new Date((dayNumber(anchor) + index * 7) * DAY));
  if (frequency !== 'monthly' && frequency !== 'yearly') return null;
  const [year, month, day] = anchor.split('-').map(Number);
  const offset = month - 1 + index * (frequency === 'yearly' ? 12 : 1);
  const targetYear = year + Math.floor(offset / 12);
  const targetMonth = offset % 12;
  if (targetYear > 9999) return null;
  const last = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  return String(targetYear).padStart(4, '0') + '-' + String(targetMonth + 1).padStart(2, '0') +
    '-' + String(Math.min(day, last)).padStart(2, '0');
}

function firstIndex(anchor, frequency, from) {
  if (from <= anchor || frequency === 'once') return 0;
  if (frequency === 'weekly') return Math.max(0, Math.floor((dayNumber(from) - dayNumber(anchor)) / 7));
  const [ay, am] = anchor.split('-').map(Number);
  const [fy, fm] = from.split('-').map(Number);
  const months = (fy - ay) * 12 + fm - am;
  return Math.max(0, Math.floor(months / (frequency === 'yearly' ? 12 : 1)) - 1);
}

export function paymentOccurrences(payments, from, to) {
  if (!validDay(from) || !validDay(to) || from > to) return [];
  const result = [];
  for (const payment of payments) {
    if (!validDay(payment.dueDate)) continue;
    const paid = payment.paid || {};
    for (const [date, entry] of Object.entries(paid)) {
      if (!validDay(date) || date < from || date > to) continue;
      result.push({ ...payment, ...entry, date, isPaid: true });
    }
    if (payment.active === false || payment.archivedAt) continue;
    let index = firstIndex(payment.dueDate, payment.frequency, from);
    for (;;) {
      const date = occurrenceDate(payment.dueDate, payment.frequency, index++);
      if (!date || date > to) break;
      if (date >= from && !paid[date]) result.push({ ...payment, date, isPaid: false });
    }
  }
  return result.sort((a, b) => a.date.localeCompare(b.date) || String(a.title).localeCompare(String(b.title)));
}

export function calculateBudget({ month, currency = 'INR', plan, payments = [], transactions = [], today = localDay() }) {
  const { start, end, days } = monthBounds(month);
  const occurrences = paymentOccurrences(payments.filter(p => (p.currency || 'INR') === currency), start, end);
  const fixed = occurrences.reduce((sum, p) => sum + p.amount, 0);
  const linked = new Set(occurrences.filter(p => p.isPaid && p.transactionId).map(p => p.transactionId));
  const expenses = transactions.filter(t => !t.deletedAt && t.type === 'expense' &&
    (t.currency || 'INR') === currency && validDay(String(t.date || '').slice(0, 10)) &&
    String(t.date).slice(0, 7) === month && Number.isSafeInteger(t.amount) && t.amount >= 0);
  const categories = {};
  let variable = 0;
  for (const t of expenses) {
    const category = t.category || 'other';
    categories[category] = (categories[category] || 0) + t.amount;
    if (!linked.has(t.id)) variable += t.amount;
  }
  const configured = Number.isSafeInteger(plan?.expectedIncome) && Number.isSafeInteger(plan?.plannedSavings);
  const disposable = configured ? plan.expectedIncome - fixed - plan.plannedSavings : null;
  const remaining = configured ? disposable - variable : null;
  const current = today.slice(0, 7) === month;
  const elapsed = current ? Number(today.slice(8, 10)) : today > end ? days : 0;
  const daysLeft = current ? days - elapsed + 1 : today < start ? days : 0;
  const limits = Object.entries(plan?.categoryLimits || {}).filter(([, limit]) => Number.isSafeInteger(limit) && limit > 0)
    .map(([category, limit]) => {
      const spent = categories[category] || 0;
      const ratio = spent / limit;
      return { category, limit, spent, ratio, warning: ratio >= 1 ? 'reached' : ratio >= 0.75 ? 'near' : null };
    });
  return { fixed, variable, categories, occurrences, disposable, remaining, daysLeft, limits,
    daily: remaining !== null && daysLeft > 0 ? Math.floor(Math.max(0, remaining) / daysLeft) : null,
    paceAhead: current && disposable !== null && disposable > 0 && variable > disposable * elapsed / days };
}

export function recurringSuggestions(transactions, payments, dismissed = [], currency = 'INR') {
  const normalize = value => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const ignored = new Set(dismissed);
  const existing = new Set(payments.filter(p => (p.currency || 'INR') === currency).map(p => normalize(p.title)));
  const groups = new Map();
  for (const t of transactions) {
    const name = normalize(t.merchant || t.description);
    const date = String(t.date || '').slice(0, 10);
    if (!name || t.deletedAt || t.type !== 'expense' || (t.currency || 'INR') !== currency ||
        !Number.isSafeInteger(t.amount) || t.amount <= 0 || !validDay(date)) continue;
    const key = name + '|' + t.amount;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ ...t, day: date });
  }
  const suggestions = [];
  for (const [key, group] of groups) {
    const name = normalize(group[0].merchant || group[0].description);
    if (ignored.has(key) || existing.has(name)) continue;
    group.sort((a, b) => a.day.localeCompare(b.day));
    const latest = group[group.length - 1];
    const previous = group.findLast(t => t.day < latest.day);
    if (!previous) continue;
    const gap = dayNumber(latest.day) - dayNumber(previous.day);
    const frequency = gap >= 25 && gap <= 35 ? 'monthly' : gap >= 6 && gap <= 8 ? 'weekly' : null;
    if (!frequency) continue;
    suggestions.push({ key, title: latest.merchant || latest.description, amount: latest.amount,
      category: latest.category || 'other', frequency, dueDate: occurrenceDate(latest.day, frequency, 1), currency });
  }
  return suggestions;
}
