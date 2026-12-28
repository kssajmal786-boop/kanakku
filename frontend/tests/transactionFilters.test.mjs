import test from 'node:test';
import assert from 'node:assert/strict';
import { filterTransactionView } from '../js/services/transactionFilters.js';

const transactions = [
  { id: 'a', type: 'expense', source: 'gmail', date: '2026-12-01T10:00:00Z' },
  { id: 'b', type: 'refund', source: 'SMS', date: '2026-12-15T12:00:00Z' },
  { id: 'c', type: 'expense', source: 'manual', date: '2026-12-31T12:00:00Z' },
  { id: 'd', type: 'income', date: 'unknown' },
];

test('keeps all records when no filters are selected', () => {
  assert.deepEqual(filterTransactionView(transactions), transactions);
});

test('matches sources without case sensitivity and supports refunds', () => {
  assert.deepEqual(filterTransactionView(transactions, { source: 'sms', type: 'refund' }).map(t => t.id), ['b']);
});

test('includes both date boundaries and excludes records without a date', () => {
  assert.deepEqual(filterTransactionView(transactions, { dateFrom: '2026-12-01', dateTo: '2026-12-15' }).map(t => t.id), ['a', 'b']);
});

test('combines filters without modifying the input', () => {
  const original = structuredClone(transactions);
  assert.deepEqual(filterTransactionView(transactions, { type: 'expense', dateFrom: '2026-12-02' }).map(t => t.id), ['c']);
  assert.deepEqual(transactions, original);
});

test('recognizes canonical refund categories and merged sources', () => {
  const record = { type: 'income', category: 'refund', source: 'gmail', sources: ['gmail', 'sms'], date: '2026-12-20' };
  assert.deepEqual(filterTransactionView([record], { type: 'refund', source: 'both' }), [record]);
  assert.deepEqual(filterTransactionView([record], { source: 'sms' }), [record]);
});

test('recognizes SMS reversals without treating ordinary income as a refund', () => {
  const records = [{ type: 'income', metadata: { smsTransactionKind: 'reversal' } }, { type: 'income', category: 'salary' }];
  assert.deepEqual(filterTransactionView(records, { type: 'refund' }), [records[0]]);
});

