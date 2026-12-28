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
  throw new Error('Timed out waiting for the loan screen');
}

test('loan screen upgrades the database, saves a plan and compares extra payments', async () => {
  const dom = new JSDOM('<main id="loans"></main>', { url: 'http://localhost/' });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.localStorage = dom.window.localStorage;
  globalThis.FormData = dom.window.FormData;
  window.Dexie = Dexie;
  const old = new Dexie('cashflow_db_anonymous');
  old.version(4).stores({ transactions: 'id, date', budgetPlans: 'id, month, currency' });
  await old.open();
  await old.budgetPlans.put({ id: '2026-01:INR', month: '2026-01', currency: 'INR' });
  await old.transactions.put({ id: 'ledger', date: '2026-01-01' });
  old.close();

  const { getDB } = await import('../js/services/db.js');
  const { renderLoans } = await import('../js/pages/loans.js');
  const db = getDB();
  const root = document.getElementById('loans');
  const click = action => root.querySelector('[data-loan-action="' + action + '"]').click();
  try {
    await renderLoans(root);
    assert.equal(await db.budgetPlans.count(), 1);
    click('new');
    const values = { lender: 'Home loan', original: '1000', outstanding: '1000', annualRate: '12',
      startDate: '2026-01-01', tenureMonths: '3', nextDate: '2026-02-01',
      frequency: 'monthly', method: 'reducing', installment: '350' };
    for (const [name, value] of Object.entries(values)) root.querySelector('[name="' + name + '"]').value = value;
    click('estimate');
    assert.ok(Number(root.querySelector('[name="installment"]').value) > 0);
    root.querySelector('[name="installment"]').value = values.installment;
    const method = root.querySelector('[name="method"]');
    method.value = 'interestOnly';
    method.dispatchEvent(new window.Event('change', { bubbles: true }));
    assert.equal(root.querySelector('#installment-field').hidden, true);
    method.value = 'reducing';
    method.dispatchEvent(new window.Event('change', { bubbles: true }));
    root.querySelector('[data-loan-form]').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    await waitFor(async () => (await db.loans.count()) === 1);
    await waitFor(() => !!root.querySelector('#loan-extra'));
    const extra = root.querySelector('#loan-extra');
    extra.value = '50';
    extra.dispatchEvent(new window.Event('input', { bubbles: true }));
    assert.match(root.querySelector('#loan-results').textContent, /Estimated interest saved/);
    assert.equal(await db.transactions.count(), 1);
    click('edit');
    assert.equal(root.querySelector('[name="lender"]').value, 'Home loan');
    click('cancel');
    window.confirm = () => true;
    click('archive');
    await waitFor(async () => !!(await db.loans.toArray())[0].archivedAt);
    assert.equal(await db.budgetPlans.count(), 1);
    assert.equal(await db.transactions.count(), 1);
  } finally {
    db.close();
    dom.window.close();
  }
});
