import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { JSDOM } from 'jsdom';

test('dashboard shortcuts open prefilled forms without saving anything', async () => {
  const dom = new JSDOM('<main id="root"></main>', { url: 'http://localhost/#/transactions?add=salary&from=dashboard' });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.localStorage = dom.window.localStorage;
  globalThis.requestAnimationFrame = callback => callback();
  window.Dexie = Dexie;
  const { getDB } = await import('../js/services/db.js');
  const { renderTransactions } = await import('../js/pages/transactions.js');
  const { renderBudgets } = await import('../js/pages/budgets.js');
  const root = document.getElementById('root');
  const db = getDB();
  try {
    await renderTransactions(root);
    assert.equal(window.location.hash, '#/transactions');
    assert.equal(document.querySelector('#txn-category').value, 'salary');
    assert.equal(document.querySelector('#type-tabs .active').dataset.type, 'income');
    assert.equal(await db.transactions.count(), 0);
    document.querySelector('.modal-backdrop').remove();
    window.history.replaceState(null, '', '#/budgets?add=subscription');
    await renderBudgets(root);
    assert.equal(window.location.hash, '#/budgets');
    assert.equal(root.querySelector('[data-form="payment"] [name="category"]').value, 'subscription');
    assert.equal(root.querySelector('[data-form="payment"] [name="frequency"]').value, 'monthly');
    assert.equal(await db.upcomingPayments.count(), 0);
  } finally {
    db.close();
    dom.window.close();
  }
});
