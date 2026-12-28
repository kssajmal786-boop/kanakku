import { getDB } from './db.js';
import { validDay } from './budgetEngine.js';
import { shoppingTotals, billKeys, findBillMatches } from './shoppingEngine.js';

const idFor = prefix => prefix + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);

export async function getShoppingData(currency) {
  const db = getDB();
  const [sessions, transactions] = await Promise.all([
    db.shoppingSessions.where('currency').equals(currency).toArray(), db.transactions.toArray()
  ]);
  return { draft: sessions.find(s => s.status === 'draft') || null,
    history: sessions.filter(s => s.status === 'completed').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    sessions, transactions: transactions.filter(t => !t.deletedAt) };
}

export async function saveShoppingDraft(draft) {
  if (!draft.currency || !Number.isSafeInteger(draft.budget) || draft.budget <= 0) throw new Error('invalid');
  shoppingTotals(draft.items);
  const db = getDB();
  return db.transaction('rw', db.shoppingSessions, async () => {
    const existing = draft.id ? await db.shoppingSessions.get(draft.id) :
      await db.shoppingSessions.where('currency').equals(draft.currency).filter(s => s.status === 'draft').first();
    if (existing && existing.status !== 'draft') throw new Error('closed');
    const id = existing?.id || idFor('shopping');
    const saved = { ...draft, id, status: 'draft', updatedAt: new Date().toISOString() };
    await db.shoppingSessions.put(saved);
    return saved;
  });
}

function validateBill(bill) {
  if (!String(bill.merchant || '').trim() || !validDay(bill.date) || !bill.currency ||
      !Number.isSafeInteger(bill.total) || bill.total <= 0 ||
      !Number.isSafeInteger(bill.subtotal) || bill.subtotal < 0 ||
      !Number.isSafeInteger(bill.discount) || bill.discount < 0 || bill.discount > bill.subtotal ||
      !Number.isSafeInteger(bill.tax) || bill.tax < 0) throw new Error('invalid');
  shoppingTotals(bill.items || []);
}

async function writeExpense(db, bill, choice, sessions) {
  validateBill(bill);
  const transactions = (await db.transactions.toArray()).filter(t => !t.deletedAt);
  const matches = findBillMatches(bill, transactions, sessions);
  if (matches.duplicateSession) throw new Error('duplicate');
  const exact = matches.candidates.filter(c => c.exact);
  if (choice && choice !== 'separate') {
    const candidate = matches.candidates.find(c => c.id === choice);
    if (!candidate || candidate.amount !== bill.total || candidate.date !== bill.date) throw new Error('changed');
    const used = sessions.some(s => s.status === 'completed' && s.transactionId === choice);
    if (used) throw new Error('duplicate');
    return choice;
  }
  if (exact.length) throw new Error('duplicate');
  if (matches.candidates.length && choice !== 'separate') throw new Error('choose');
  const id = idFor('tx');
  const metadata = { billNumber: bill.billNumber || '', fingerprint: bill.fingerprint || null };
  await db.transactions.add({ id, date: bill.date, amount: bill.total, currency: bill.currency, type: 'expense',
    category: bill.category || 'shopping', paymentMethod: bill.paymentMethod || 'unknown',
    source: bill.source === 'receipt' || bill.fingerprint || bill.billNumber ? 'receipt' : 'manual',
    merchant: bill.merchant.trim(), description: bill.merchant.trim(), reference: null, metadata,
    note: bill.gstin ? 'GSTIN: ' + bill.gstin : '',
    createdAt: new Date().toISOString() });
  return id;
}

export async function completeShopping(sessionId, bill, choice = '') {
  const db = getDB();
  return db.transaction('rw', db.shoppingSessions, db.transactions, async () => {
    const session = await db.shoppingSessions.get(sessionId);
    if (!session || session.status !== 'draft' || session.currency !== bill.currency) throw new Error('closed');
    const sessions = await db.shoppingSessions.toArray();
    const transactionId = await writeExpense(db, { ...bill, sessionId }, choice, sessions);
    const saved = { ...session, status: 'completed', bill, transactionId, updatedAt: new Date().toISOString() };
    await db.shoppingSessions.put(saved);
    return saved;
  });
}

// The existing receipt entry point shares the duplicate checks.
export async function saveReviewedReceipt(bill, choice = '') {
  const db = getDB();
  return db.transaction('rw', db.shoppingSessions, db.transactions, async () => {
    const sessions = await db.shoppingSessions.toArray();
    return writeExpense(db, bill, choice, sessions);
  });
}

export async function previewBillMatches(bill) {
  const db = getDB();
  const [sessions, transactions] = await Promise.all([db.shoppingSessions.toArray(), db.transactions.toArray()]);
  return findBillMatches(bill, transactions, sessions);
}
