import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { JSDOM } from 'jsdom';
import { getDB } from '../js/services/db.js';
import { importAutomatically, getTransactionReviews, resolveTransactionReview } from '../js/services/transactionReview.js';

const email = (accountId, extra = {}) => ({
  id: 'same-message-derived-id', source: 'gmail', type: 'expense', amount: 50000,
  currency: 'INR', date: '2026-12-26', merchant: 'Shop', reference: 'REF123456',
  metadata: { sourceFactsVersion: 1, gmailAccountId: accountId, gmailMessageId: 'message-1' }, ...extra,
});

test('account-scoped imports preserve source records and flag uncertain matches', async () => {
  const dom = new JSDOM('', { url: 'http://localhost/' });
  globalThis.window = dom.window;
  window.Dexie = Dexie;
  const db = getDB();
  try {
    await db.open();
    const result = await importAutomatically([email('account-a'), email('account-b')]);
    assert.equal(result.added, 1);
    assert.equal(result.merged, 1);
    const [merged] = await db.transactions.toArray();
    assert.deepEqual(merged.metadata.sourceRecords.map(r => r.accountId).sort(), ['account-a', 'account-b']);
    assert.equal((await importAutomatically([email('account-b')])).skipped, 1);
    const other = email('account-c', { reference: null });
    assert.equal((await importAutomatically([other])).review, 1);
    const [review] = await getTransactionReviews();
    await resolveTransactionReview(review.id, 'separate');
    assert.equal(await db.transactions.count(), 2);
  } finally {
    db.close();
    dom.window.close();
  }
});
