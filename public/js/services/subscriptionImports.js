import { getDB } from './db.js';
import { localDay, monthBounds, paymentOccurrences, validDay } from './budgetEngine.js';

const service = /\b(netflix|spotify|disney\s*\+|hotstar|jiohotstar|sonyliv|zee5|youtube\s+premium|apple\s+music|google\s+one|icloud\+|microsoft\s+365|adobe\s+creative\s+cloud|amazon\s+prime\s+video)(?=\W|$)/i;
const words = /\b(subscription|membership|recurring\s+(?:payment|charge|debit)|(?:monthly|annual|yearly)\s+(?:subscription|membership|renewal))\b/i;
const excluded = /\b(refund(?:ed)?|reversal|reversed|cashback|gift\s*card|voucher)\b/i;
const generic = new Set(['', 'other', 'uncategorized', 'entertainment', 'shopping', 'bills', 'utilities']);
const normalize = value => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

function dayOf(value) {
  const text = String(value || '');
  if (validDay(text)) return text;
  const date = new Date(text);
  return text.includes('T') && !Number.isNaN(date.getTime()) ? localDay(date) : null;
}

function imported(t) {
  return ['gmail', 'sms'].includes(t.source) || (Array.isArray(t.sources) && t.sources.some(s => ['gmail', 'sms'].includes(s)));
}

export function classifyImportedSubscription(t) {
  if (!t || !imported(t) || t.type !== 'expense' || ['refund', 'reversal'].includes(t.metadata?.smsTransactionKind)
      || t.category === 'refund') return t;
  const text = [t.merchant, t.description].filter(Boolean).join(' ');
  if (excluded.test(text) || (!service.test(text) && !words.test(text))) return t;
  // Keep explicit manual categories and other specific categories intact.
  if (t.source === 'manual' || (!generic.has(t.category || '') && t.category !== 'subscription')) return t;
  return t.category === 'subscription' ? t : { ...t, category: 'subscription' };
}

function sameService(title, t) {
  const merchant = t.merchant || t.description || '';
  const a = service.exec(title || '')?.[1];
  const b = service.exec(merchant)?.[1];
  if (a && b) return normalize(a) === normalize(b);
  const name = normalize(title);
  const other = normalize(merchant);
  return name.length >= 4 && (other === name || (' ' + other + ' ').includes(' ' + name + ' '));
}

// A confirmed charge can settle one matching schedule. Ambiguous matches stay for review.
export function findSubscriptionPayment(t, payments) {
  if (!t || t.deletedAt || !imported(t) || t.type !== 'expense' || t.category !== 'subscription'
      || ['refund', 'reversal'].includes(t.metadata?.smsTransactionKind)
      || excluded.test([t.merchant, t.description].filter(Boolean).join(' '))
      || !Number.isSafeInteger(t.amount) || t.amount <= 0) return null;
  const day = dayOf(t.date);
  if (!day) return null;
  if (payments.some(p => Object.values(p.paid || {}).some(entry => entry.transactionId === t.id))) return null;
  const { start, end } = monthBounds(day.slice(0, 7));
  const candidates = payments.filter(p => p.category === 'subscription' && p.active !== false && !p.archivedAt
    && (p.currency || 'INR') === (t.currency || 'INR') && sameService(p.title, t))
    .flatMap(p => paymentOccurrences([p], start, end)
      .filter(o => o.amount === t.amount && (!o.isPaid || !o.transactionId)
        && Math.abs(Date.parse(o.date + 'T00:00:00Z') - Date.parse(day + 'T00:00:00Z')) <= 5 * 86400000)
      .map(o => ({ payment: p, occurrence: o })));
  return candidates.length === 1 ? candidates[0] : null;
}

export async function reconcileSubscriptionRows(db, transactions, payments) {
  for (const original of transactions) {
    if (original.deletedAt) continue;
    const t = classifyImportedSubscription(original);
    if (t !== original) await db.transactions.update(t.id, { category: t.category });
    const match = findSubscriptionPayment(t, payments);
    if (!match) continue;
    const { payment, occurrence } = match;
    const previous = payment.paid?.[occurrence.date] || {};
    const paid = { ...payment.paid, [occurrence.date]: { ...previous,
      title: previous.title || occurrence.title, amount: occurrence.amount,
      category: occurrence.category, transactionId: t.id, paidAt: previous.paidAt || new Date().toISOString() } };
    await db.upcomingPayments.update(payment.id, { paid });
    payment.paid = paid;
  }
}

// Revisit previously imported charges too. Repeated runs leave linked records unchanged.
export async function reconcileImportedSubscriptions() {
  const db = getDB();
  await db.transaction('rw', db.transactions, db.upcomingPayments, async () => {
    const [transactions, payments] = await Promise.all([db.transactions.toArray(), db.upcomingPayments.toArray()]);
    await reconcileSubscriptionRows(db, transactions, payments);
  });
}
