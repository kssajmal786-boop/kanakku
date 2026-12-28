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
  throw new Error('Timed out waiting for the budget screen');
}

test('budget screen saves plans and links a paid schedule without duplicating the ledger', async () => {
  const dom = new JSDOM('<main id="budget"></main>', { url: 'http://localhost/' });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.localStorage = dom.window.localStorage;
  globalThis.FormData = dom.window.FormData;
  window.Dexie = Dexie;

  const { localDay } = await import('../js/services/budgetEngine.js');
  const day = localDay();
  const month = day.slice(0, 7);
  // Start with an older schema to exercise the additive upgrade.
  const old = new Dexie('cashflow_db_anonymous');
  old.version(3).stores({ transactions: 'id, date, type, category, paymentMethod, source, amount, createdAt, [date+type]' });
  await old.open();
  await old.transactions.put({ id: 'existing', date: day + 'T12:00:00Z', type: 'expense',
    amount: 100000, currency: 'INR', category: 'rent', merchant: 'Rent', source: 'manual' });
  old.close();

  const { getDB } = await import('../js/services/db.js');
  const { renderBudgets } = await import('../js/pages/budgets.js');
  const root = document.getElementById('budget');
  const submit = selector => root.querySelector(selector).dispatchEvent(
    new window.Event('submit', { bubbles: true, cancelable: true }));
  const click = selector => root.querySelector(selector).click();
  const db = getDB();
  try {
    await renderBudgets(root);
    assert.equal(await db.transactions.count(), 1);
    root.querySelector('[name="income"]').value = '5000';
    root.querySelector('[name="savings"]').value = '500';
    root.querySelector('[name="limit:rent"]').value = '1200';
    submit('[data-form="plan"]');
    await waitFor(async () => !!(await db.budgetPlans.get(month + ':INR')));
    await waitFor(() => root.textContent.includes('Saved.'));
    click('[data-action="new"]');
    root.querySelector('[name="title"]').value = 'Rent';
    root.querySelector('[name="amount"]').value = '1000';
    root.querySelector('[name="category"]').value = 'rent';
    root.querySelector('[name="dueDate"]').value = day;
    root.querySelector('[name="frequency"]').value = 'monthly';
    submit('[data-form="payment"]');
    await waitFor(async () => (await db.upcomingPayments.count()) === 1);
    await waitFor(() => !!root.querySelector('[data-action="pay"]'));
    click('[data-action="pay"]');
    root.querySelector('[name="transaction"]').value = 'existing';
    submit('[data-form="paid"]');
    await waitFor(async () => !!(await db.upcomingPayments.toArray())[0].paid?.[day]);
    await waitFor(() => !!root.querySelector('[data-action="undo"]'));
    assert.equal(await db.transactions.count(), 1);
    assert.equal((await db.upcomingPayments.toArray())[0].paid[day].transactionId, 'existing');
    click('[data-action="undo"]');
    await waitFor(async () => !(await db.upcomingPayments.toArray())[0].paid?.[day]);
    assert.equal(await db.transactions.count(), 1);
    await waitFor(() => !!root.querySelector('[data-action="pay"]'));
    click('[data-action="pay"]');
    root.querySelector('[name="transaction"]').value = 'existing';
    submit('[data-form="paid"]');
    await waitFor(async () => !!(await db.upcomingPayments.toArray())[0].paid?.[day]);
    await waitFor(() => !!root.querySelector('[data-action="toggle"]'));
    click('[data-action="toggle"]');
    await waitFor(async () => (await db.upcomingPayments.toArray())[0].active === false);
    await waitFor(() => root.textContent.includes('Paused'));
    window.confirm = () => true;
    click('[data-action="archive"]');
    await waitFor(async () => !!(await db.upcomingPayments.toArray())[0].archivedAt);
    assert.equal((await db.upcomingPayments.toArray())[0].paid[day].transactionId, 'existing');
    assert.equal(await db.transactions.count(), 1);
  } finally {
    db.close();
    dom.window.close();
  }
});
