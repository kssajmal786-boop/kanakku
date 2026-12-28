import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { JSDOM } from 'jsdom';
import { compareImports, importForReview, getTransactionReviews, resolveTransactionReview } from '../js/services/transactionReview.js';
import { getDB } from '../js/services/db.js';

const txn = (id, extra = {}) => ({ id, amount: 12500, type: 'expense', currency: 'INR',
  date: '2026-03-10T12:00:00Z', merchant: 'Shop', source: 'gmail', ...extra });

test('matching requires evidence beyond amount and respects conflicting references', () => {
  assert.equal(compareImports(txn('a'), txn('b', { merchant: 'Other' })), null);
  assert.equal(compareImports(txn('a'), txn('b')), 'possible');
  assert.equal(compareImports(txn('a', { reference: 'R1' }), txn('b', { reference: 'R2' })), null);
  assert.equal(compareImports(txn('a', { reference: 'R1' }), txn('b', { reference: 'R1' })), 'reference');
  assert.equal(compareImports(txn('a', { reference: 'R1', accountReference: '1111' }),
    txn('b', { reference: 'R1', accountReference: '2222' })), null);
  assert.equal(compareImports(txn('a'), txn('b', { type: 'income' })), null);
});

test('imports preserve sources, queue uncertain matches and keep distinct payments', async () => {
  const dom = new JSDOM('', { url: 'http://localhost/' });
  globalThis.window = dom.window;
  window.Dexie = Dexie;
  const old = new Dexie('cashflow_db_anonymous');
  old.version(6).stores({ transactions: 'id, date', shoppingSessions: 'id, currency' });
  await old.open();
  await old.transactions.put(txn('original', { reference: 'R1', metadata: { gmailMessageId: 'm1' } }));
  await old.close();
  const db = getDB();
  try {
    await db.open();
    const result = await importForReview([
      txn('sms', { source: 'sms', reference: 'R1', metadata: { smsHash: 's1' } }),
      txn('possible', { source: 'sms' }),
      txn('different', { merchant: 'Other', source: 'sms' })
    ]);
    assert.deepEqual(result, { added: 1, skipped: 0, merged: 1, review: 1 });
    assert.deepEqual((await db.transactions.get('original')).sources.sort(), ['gmail', 'sms']);
    assert.equal((await getTransactionReviews()).length, 1);
    assert.equal((await importForReview([txn('possible', { source: 'sms' })])).skipped, 1);
    await resolveTransactionReview('possible', 'separate');
    assert.equal(await db.transactions.count(), 3);
    assert.equal((await getTransactionReviews()).length, 0);
    await importForReview([txn('another', { source: 'sms' })]);
    await resolveTransactionReview('another', 'original');
    assert.equal(await db.transactions.count(), 3);
    await assert.rejects(resolveTransactionReview('another', 'separate'));
  } finally {
    db.close();
    dom.window.close();
  }
});
