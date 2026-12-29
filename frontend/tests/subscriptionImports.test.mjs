import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { JSDOM } from 'jsdom';
import { getDB } from '../js/services/db.js';
import { importForReview, resolveTransactionReview } from '../js/services/transactionReview.js';
import { classifyImportedSubscription, findSubscriptionPayment, reconcileImportedSubscriptions } from '../js/services/subscriptionImports.js';
import { getFinancialOverview } from '../js/services/financialOverview.js';

const charge = (id, extra = {}) => ({ id, type: 'expense', amount: 64900, currency: 'INR',
  date: '2026-03-10', merchant: 'NETFLIX INDIA', category: 'entertainment', source: 'gmail', ...extra });
const schedule = (id = 'netflix', extra = {}) => ({ id, title: 'Netflix', amount: 64900, currency: 'INR',
  dueDate: '2026-03-10', frequency: 'monthly', category: 'subscription', active: true, paid: {}, ...extra });

test('only suitable imported expenses and unambiguous schedules are matched', () => {
  assert.equal(classifyImportedSubscription(charge('a')).category, 'subscription');
  assert.equal(classifyImportedSubscription(charge('b', { source: 'sms' })).category, 'subscription');
  assert.equal(classifyImportedSubscription(charge('c', { type: 'income' })).category, 'entertainment');
  assert.equal(classifyImportedSubscription(charge('d', { category: 'refund' })).category, 'refund');
  assert.equal(classifyImportedSubscription(charge('e', { merchant: 'Amazon', category: 'shopping' })).category, 'shopping');
  assert.equal(classifyImportedSubscription(charge('f', { source: 'manual' })).category, 'entertainment');
  const t = classifyImportedSubscription(charge('a'));
  assert.equal(findSubscriptionPayment(t, [schedule()]).payment.id, 'netflix');
  assert.equal(findSubscriptionPayment(t, [schedule(), schedule('other')]), null);
  assert.equal(findSubscriptionPayment(t, [schedule('wrong', { amount: 50000 })]), null);
  assert.equal(findSubscriptionPayment(t, [schedule('wrong', { currency: 'USD' })]), null);
  assert.equal(findSubscriptionPayment(t, [schedule('wrong', { dueDate: '2026-03-25' })]), null);
});

test('imports and older charges settle a matching schedule without creating another expense', async () => {
  const dom = new JSDOM('', { url: 'http://localhost/' });
  globalThis.window = dom.window;
  window.Dexie = Dexie;
  const db = getDB();
  try {
    await db.upcomingPayments.put(schedule());
    await db.transactions.put({ id: 'salary', type: 'income', amount: 3000000, currency: 'INR', date: '2026-03-01' });
    await importForReview([charge('gmail-charge', { reference: 'R1' })]);
    assert.equal((await db.transactions.get('gmail-charge')).category, 'subscription');
    assert.equal((await db.upcomingPayments.get('netflix')).paid['2026-03-10'].transactionId, 'gmail-charge');
    await importForReview([charge('sms-charge', { source: 'sms', reference: 'R1' })]);
    assert.equal(await db.transactions.count(), 2);
    await reconcileImportedSubscriptions();
    await reconcileImportedSubscriptions();
    const d = await getFinancialOverview('INR', '2026-03-10');
    assert.equal(d.expenses, 64900);
    assert.equal(d.netCashFlow, 2935100);
    assert.equal(d.spendingGuide.reservedBills, 0);
    assert.deepEqual((await db.transactions.get('gmail-charge')).sources.sort(), ['gmail', 'sms']);
    await db.upcomingPayments.put(schedule('music', { title: 'Spotify', amount: 11900 }));
    await db.transactions.put(charge('old-sms', { merchant: 'Spotify', amount: 11900, source: 'sms' }));
    await reconcileImportedSubscriptions();
    assert.equal((await db.upcomingPayments.get('music')).paid['2026-03-10'].transactionId, 'old-sms');
    await db.transactions.clear();
    await db.upcomingPayments.clear();
    await db.transactionReviews.clear();
    await db.upcomingPayments.put(schedule());
    await importForReview([charge('review', { source: 'sms', needsReview: true })]);
    assert.deepEqual((await db.upcomingPayments.get('netflix')).paid, {});
    await resolveTransactionReview('review', 'separate');
    assert.equal((await db.upcomingPayments.get('netflix')).paid['2026-03-10'].transactionId, 'review');
    assert.equal(await db.transactions.count(), 1);
  } finally {
    db.close();
    dom.window.close();
  }
});
