import test from 'node:test';
import assert from 'node:assert/strict';
import {
  shoppingTotals, shoppingWarning, parseBillDetails, billFingerprint, findBillMatches
} from '../js/services/shoppingEngine.js';

test('calculates quantities, discounts and tax in minor units', () => {
  const result = shoppingTotals([{ name: 'Rice', quantity: 2, unitPrice: 1250 },
    { name: 'Fruit', quantity: 0.5, unitPrice: 999 }], 100, 150);
  assert.equal(result.subtotal, 3000);
  assert.equal(result.total, 3050);
  assert.throws(() => shoppingTotals([{ name: '', quantity: 1, unitPrice: 100 }]));
  assert.throws(() => shoppingTotals([], 1, 0));
});

test('warns at each threshold and reports excess separately', () => {
  assert.deepEqual([74, 75, 90, 100, 101].map(n => shoppingWarning(n, 100)),
    [null, 'near', 'high', 'reached', 'exceeded']);
  assert.equal(shoppingWarning(50, 0), null);
});

test('extracts editable bill lines and adjustment candidates', () => {
  const text = 'Market\nInvoice No: AB123\nMilk 2 x 45.00 90.00\nBread 35.00\nSubtotal 125.00\nDiscount 5.00\nCGST 5% 3.00\nSGST 5% 3.00\nGrand Total 126.00';
  const bill = parseBillDetails(text);
  assert.equal(bill.billNumber, 'AB123');
  assert.deepEqual(bill.items, [{ name: 'Milk', quantity: 2, unitPrice: 4500 },
    { name: 'Bread', quantity: 1, unitPrice: 3500 }]);
  assert.equal(bill.subtotal, 12500);
  assert.equal(bill.discount, 500);
  assert.equal(bill.tax, 600);
  assert.equal(bill.total, 12600);
  assert.equal(billFingerprint(text), billFingerprint(text.toUpperCase()));
});

test('unknown OCR fields remain unset and matches distinguish exact from possible', () => {
  const parsed = parseBillDetails('Unreadable text');
  assert.equal(parsed.total, null);
  assert.equal(parsed.subtotal, null);
  const bill = { merchant: 'Market', date: '2026-12-10', currency: 'INR', total: 12600, billNumber: 'A1' };
  const transactions = [
    { id: 'a', merchant: 'Market', date: bill.date, amount: 12600, type: 'expense', metadata: { billNumber: 'A1' } },
    { id: 'b', merchant: 'Market', date: bill.date, amount: 12600, type: 'expense' },
    { id: 'c', merchant: 'Other', date: bill.date, amount: 12600, type: 'expense' }
  ];
  assert.deepEqual(findBillMatches(bill, transactions, []).candidates.map(c => [c.id, c.exact]),
    [['a', true], ['b', false]]);
  assert.equal(findBillMatches(bill, [], [{ id: 's', status: 'completed', currency: 'INR', bill }]).duplicateSession, true);
});
