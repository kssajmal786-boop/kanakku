import test from 'node:test';
import assert from 'node:assert/strict';
import { findReceiptTotal } from '../js/services/receiptTotals.js';
import { findReceiptDate, parseReceiptText } from '../js/services/receiptOcr.js';
import { parseBillDetails } from '../js/services/shoppingEngine.js';

test('final bill labels take precedence over subtotals, tax and cash tendered', () => {
  const text = 'Sample Mart\nSubtotal 1,000.00\nTotal tax 180.00\nGrand Total ₹1,180.00\nCash 2,000.00\nChange 820.00';
  assert.equal(findReceiptTotal(text), 118000);
  assert.equal(parseReceiptText(text).amount, 1180);
  assert.equal(parseBillDetails(text).total, 118000);
  assert.equal(findReceiptTotal('Total 100.00\nDiscount 10.00\nAmount Paid 90.00'), 9000);
  assert.equal(findReceiptTotal('Total Payable\nRs. 125.50'), 12550);
});

test('unclear bills leave the total blank for review', () => {
  const text = 'Sample Store\nSubtotal 100.00\nTotal Tax 18.00\nCash 200.00\nChange 82.00';
  assert.equal(findReceiptTotal(text), null);
  assert.equal(parseReceiptText(text).amount, 0);
  assert.equal(parseBillDetails(text).total, null);
  assert.equal(parseReceiptText('Sample Store\nSubtotal ₹100.00').amount, 0);
  assert.equal(findReceiptTotal('Total Items 3\nTotal Savings 20.00'), null);
  assert.equal(findReceiptTotal('Total 3 items'), null);
});

test('receipt dates are validated without calendar rollover or timezone shifts', () => {
  assert.equal(findReceiptDate('Date 2026-02-28'), '2026-02-28');
  assert.equal(findReceiptDate('Date 28/02/2026'), '2026-02-28');
  assert.equal(findReceiptDate('Date 29 Feb 2028'), '2028-02-29');
  assert.equal(findReceiptDate('Date 31/02/2026'), null);
  assert.equal(findReceiptDate('Date 2026-13-01'), null);
});
