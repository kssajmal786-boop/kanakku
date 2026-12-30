import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import Dexie from 'dexie';
import { JSDOM } from 'jsdom';

async function until(check) {
  for (let i = 0; i < 150; i++) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('Timed out');
}

test('calendar saves events and reminders and insights use the local ledger', async () => {
  const dom = new JSDOM('<main id="root"></main>', { url: 'http://localhost/#/calendar' });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.localStorage = dom.window.localStorage;
  globalThis.FormData = dom.window.FormData;
  window.Dexie = Dexie;
  const { getDB } = await import('../js/services/db.js');
  const { localDay } = await import('../js/services/budgetEngine.js');
  const { renderCalendar } = await import('../js/pages/calendar.js');
  const { renderInsights } = await import('../js/pages/insights.js');
  const db = getDB();
  const root = document.querySelector('#root');
  try {
    await db.open();
    await renderCalendar(root);
    assert.match(root.textContent, /Financial Calendar/);
    root.querySelector('[data-cal-action="week"]').click();
    await until(() => root.textContent.includes('Next 30 days'));
    root.querySelector('[data-cal-action="new"]').click();
    await until(() => root.querySelector('[data-calendar-form="event"]'));
    const form = root.querySelector('[data-calendar-form="event"]');
    form.elements.title.value = 'Electricity';
    form.elements.amount.value = '500';
    form.elements.dueDate.value = localDay();
    form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await until(async () => (await db.upcomingPayments.count()) === 1);
    await until(() => root.textContent.includes('Electricity'));
    await db.transactions.put({ id: 'food', source: 'manual', type: 'expense', amount: 50000,
      currency: 'INR', category: 'food', merchant: 'Cafe', date: localDay() });
    await renderCalendar(root);
    root.querySelector('[data-cal-action="paid"]').click();
    await until(() => root.querySelector('[data-calendar-form="payment-link"]'));
    const link = root.querySelector('[data-calendar-form="payment-link"]');
    link.elements.transaction.value = 'food';
    link.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await until(async () => Object.values((await db.upcomingPayments.toArray())[0].paid || {})
      .some(p => p.transactionId === 'food'));
    await until(() => root.textContent.includes('Paid status recorded.'));
    await renderInsights(root);
    assert.match(root.textContent, /Spending Insights/);
    assert.match(root.textContent, /Money Leaks/);
    root.querySelector('[data-chart="weeks"]').click();
    root.querySelector('[data-insight-row]').click();
    assert.match(root.querySelector('#chart-detail').textContent, /1 transactions/);
    const { markLoanOccurrence } = await import('../js/services/planningStore.js');
    await assert.rejects(markLoanOccurrence('INR', { loanId: 'loan', date: localDay(),
      title: 'Loan', amount: 50000 }, false, 'food'), /cannot be linked/);
  } finally {
    db.close();
    dom.window.close();
  }
});
