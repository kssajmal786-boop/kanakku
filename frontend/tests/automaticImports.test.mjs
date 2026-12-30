import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { JSDOM } from 'jsdom';
import { getDB } from '../js/services/db.js';
import { importAutomatically } from '../js/services/transactionReview.js';
import { knownParty, partyLabel } from '../js/services/transactionParty.js';

const alert = (id, extra = {}) => ({
  id, source: 'gmail', type: 'expense', amount: 50000, currency: 'INR',
  date: '2026-12-26', merchant: 'ZOMATO', description: 'Payment to ZOMATO',
  metadata: { sourceFactsVersion: 1, gmailMessageId: id }, ...extra
});

test('automatic imports skip ambiguity, preserve explicit facts and refresh old labels on resync', async () => {
  const dom = new JSDOM('', { url: 'http://localhost/' });
  globalThis.window = dom.window;
  window.Dexie = Dexie;
  const db = getDB();
  try {
    await db.open();
    const first = alert('first');
    await db.transactions.put({ ...first, merchant: 'Bank name', description: 'Old guess',
      metadata: { gmailMessageId: 'first' } });
    assert.equal(knownParty(await db.transactions.get('first')), null);
    const result = await importAutomatically([
      first,
      alert('possible', { source: 'sms', metadata: { sourceFactsVersion: 1, smsHash: 's1' } }),
      alert('unknown', { merchant: null, description: 'Bank credit', type: 'income' }),
      alert('unverified', { metadata: {} }),
      alert('uncertain', { needsReview: true }),
    ]);
    assert.deepEqual(result, { added: 1, skipped: 0, merged: 1, review: 1, unresolved: 2 });
    assert.equal((await db.transactions.get('first')).merchant, 'ZOMATO');
    assert.equal(partyLabel(await db.transactions.get('unknown')), 'Sender not provided');
    assert.equal(await db.transactionReviews.count(), 1);
    assert.equal((await importAutomatically([first])).skipped, 1);
    await db.transactions.put({ ...alert('edited'), merchant: 'My label', updatedAt: '2026-12-27',
      metadata: { gmailMessageId: 'edited', partyEdited: true } });
    await importAutomatically([alert('edited')]);
    assert.equal(knownParty(await db.transactions.get('edited')), 'My label');
  } finally {
    db.close();
    dom.window.close();
  }
});
