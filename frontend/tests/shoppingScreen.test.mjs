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
  throw new Error('Timed out waiting for the shopping screen');
}

test('shopping draft, live warning and confirmed checkout preserve the ledger on duplicates', async () => {
  const dom = new JSDOM('<main id="shopping"></main>', { url: 'http://localhost/' });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.localStorage = dom.window.localStorage;
  globalThis.FormData = dom.window.FormData;
  globalThis.Event = dom.window.Event;
  window.Dexie = Dexie;
  const { getDB } = await import('../js/services/db.js');
  const { renderShopping } = await import('../js/pages/shopping.js');
  const { saveShoppingDraft, completeShopping, saveReviewedReceipt } = await import('../js/services/shoppingStore.js');
  const db = getDB();
  const originalImage = globalThis.Image;
  const originalCreateUrl = URL.createObjectURL;
  const originalRevokeUrl = URL.revokeObjectURL;
  const root = document.getElementById('shopping');
  const click = action => root.querySelector('[data-shop-action="' + action + '"]').click();
  const submit = name => root.querySelector('[data-shop-form="' + name + '"]')
    .dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  try {
    await renderShopping(root);
    root.querySelector('[name="budget"]').value = '100';
    click('add-line');
    root.querySelector('[data-field="name"]').value = 'Rice';
    root.querySelector('[data-field="unitPrice"]').value = '110';
    root.querySelector('[data-field="unitPrice"]').dispatchEvent(new window.Event('input', { bubbles: true }));
    assert.match(root.querySelector('[data-warning]').textContent, /exceeded/);
    click('checkout');
    await waitFor(() => !!root.querySelector('[data-shop-form="review"]'));
    root.querySelector('[name="merchant"]').value = 'Market';
    root.querySelector('[name="billNumber"]').value = 'B123';
    submit('review');
    await waitFor(async () => (await db.shoppingSessions.toArray()).some(s => s.status === 'completed'));
    await waitFor(() => root.textContent.includes('Shopping session and expense saved.'));
    assert.equal(await db.transactions.count(), 1);
    const session = (await db.shoppingSessions.toArray()).find(s => s.status === 'completed');
    await assert.rejects(() => saveReviewedReceipt({ ...session.bill, source: 'receipt' }), /duplicate/);
    const draft = await saveShoppingDraft({ currency: 'INR', budget: 10000, items: [] });
    await assert.rejects(() => completeShopping(draft.id, session.bill), /duplicate/);
    assert.equal(await db.transactions.count(), 1);

    // Exercise the OCR review path with a local engine stub.
    globalThis.Image = class {
      width = 10;
      height = 10;
      set src(value) { queueMicrotask(() => this.onload()); }
    };
    URL.createObjectURL = () => 'blob:test';
    URL.revokeObjectURL = () => {};
    window.HTMLCanvasElement.prototype.getContext = () => ({
      drawImage() {}, getImageData() { return { data: new Uint8ClampedArray(4) }; }, putImageData() {}
    });
    window.Tesseract = { recognize: async () => ({ data: {
      text: 'Corner Market\nBill No: C456\nMilk 2 x 20.00 40.00\nSubtotal 40.00\nTax 2.00\nGrand Total 42.00'
    } }) };
    root.querySelector('[name="budget"]').value = '100';
    const scan = root.querySelector('#shopping-scan');
    Object.defineProperty(scan, 'files', { value: [new Blob(['test'])] });
    scan.dispatchEvent(new window.Event('change', { bubbles: true }));
    await waitFor(() => !!root.querySelector('[data-shop-form="review"]'));
    assert.equal(root.querySelector('[name="billNumber"]').value, 'C456');
    assert.equal(root.querySelector('[data-field="name"]').value, 'Milk');
    assert.equal(root.querySelector('[name="total"]').value, '42.00');
    assert.equal(await db.transactions.count(), 1);
    submit('review');
    await waitFor(async () => (await db.transactions.count()) === 2);

    await waitFor(() => !!root.querySelector('#shopping-scan'));
    window.Tesseract = { recognize: async () => ({ data: {
      text: 'Corner Market\nSubtotal ₹40.00\nTotal Tax 2.00'
    } }) };
    root.querySelector('[name="budget"]').value = '100';
    const unclearScan = root.querySelector('#shopping-scan');
    Object.defineProperty(unclearScan, 'files', { value: [new Blob(['test'])] });
    unclearScan.dispatchEvent(new window.Event('change', { bubbles: true }));
    await waitFor(() => !!root.querySelector('[data-shop-form="review"]'));
    assert.equal(root.querySelector('[name="total"]').value, '');
    assert.equal(await db.transactions.count(), 2);
    click('cancel-review');

    const existingBill = { ...session.bill, merchant: 'Another market', billNumber: 'D789',
      fingerprint: null, source: 'receipt' };
    const existingId = await saveReviewedReceipt(existingBill);
    const linkedDraft = await saveShoppingDraft({ currency: 'INR', budget: 20000, items: [] });
    const linked = await completeShopping(linkedDraft.id, existingBill, existingId);
    assert.equal(linked.transactionId, existingId);
    assert.equal(await db.transactions.count(), 3);
    await assert.rejects(() => saveReviewedReceipt(existingBill), /duplicate/);
  } finally {
    globalThis.Image = originalImage;
    URL.createObjectURL = originalCreateUrl;
    URL.revokeObjectURL = originalRevokeUrl;
    db.close();
    dom.window.close();
  }
});
