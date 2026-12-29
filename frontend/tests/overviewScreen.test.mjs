import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { JSDOM } from 'jsdom';

async function waitFor(check) {
  for (let i = 0; i < 100; i++) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('Timed out waiting for screen');
}

test('dashboard displays local data and the transaction screen resolves an import', async () => {
  const dom = new JSDOM('<main id="main-content"></main>', { url: 'http://localhost/#/dashboard' });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.localStorage = dom.window.localStorage;
  globalThis.CustomEvent = dom.window.CustomEvent;
  window.Dexie = Dexie;
  const { getDB } = await import('../js/services/db.js');
  const { importForReview } = await import('../js/services/transactionReview.js');
  const { localDay } = await import('../js/services/budgetEngine.js');
  const { renderDashboard } = await import('../js/pages/dashboard.js');
  const { renderTransactions } = await import('../js/pages/transactions.js');
  const db = getDB();
  const today = localDay();
  const root = document.getElementById('main-content');
  try {
    await db.transactions.put({ id: 'income', type: 'income', amount: 1000000, currency: 'INR',
      date: today, merchant: 'Employer', category: 'salary', source: 'manual' });
    await db.budgetPlans.put({ id: today.slice(0, 7) + ':INR', month: today.slice(0, 7),
      currency: 'INR', expectedIncome: 1000000, plannedSavings: 100000, categoryLimits: {} });
    await renderDashboard(root);
    assert.match(root.textContent, /Dashboard/);
    assert.match(root.textContent, /Spent today/);
    assert.match(root.textContent, /Salary received this month/);
    assert.match(root.textContent, /Remaining this month/);
    assert.match(root.textContent, /Daily spending limit/);
    assert.match(root.textContent, /Subscriptions/);
    assert.match(root.textContent, /Loans/);
    assert.equal(root.querySelector('a[href="#/shopping"]').textContent, 'Open calculator');
    assert.match(root.textContent, /10,000/);
    const expense = { id: 'expense', type: 'expense', amount: 5000, currency: 'INR',
      date: today, merchant: 'Shop', source: 'gmail' };
    await db.transactions.put(expense);
    await importForReview([{ ...expense, id: 'sms', source: 'sms' }]);
    await renderTransactions(root);
    assert.match(root.textContent, /Review imported transactions/);
    root.querySelector('[data-choice="expense"]').click();
    await waitFor(async () => (await db.transactionReviews.count()) === 0);
    assert.deepEqual((await db.transactions.get('expense')).sources.sort(), ['gmail', 'sms']);
  } finally {
    db.close();
    dom.window.close();
  }
});
