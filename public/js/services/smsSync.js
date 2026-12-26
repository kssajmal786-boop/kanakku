// ============================================================
// SMS Sync Service — Ephemeral Relay Pull + Cross-Source Merge
// ============================================================
// Coordinates between:
//   1. Backend GET /sms/pending  (decrypts relayed SMS transactions)
//   2. Backend POST /sms/deduplicate (reusable Gmail + SMS merger)
//   3. Local IndexedDB           (stores unified canonical ledger)
//   4. Backend POST /sms/ack     (purges relayed payloads from server)
// ============================================================

import {
  fetchPendingSmsTransactions,
  deduplicateSmsBatch,
  ackSmsTransactions,
} from './apiClient.js';
import {
  getAllTransactions,
  addTransactions,
  upsertMergedTransaction,
} from './transactionStore.js';
import { refreshDashboard } from './dashboardService.js';

/**
 * Pull pending SMS transactions from the encrypted relay, deduplicate &
 * merge them against existing local transactions (Gmail, manual, receipt,
 * SMS), save to IndexedDB, and acknowledge so the server deletes them.
 */
export async function syncPendingSmsTransactions() {
  const { transactions = [], reviewTransactions = [] } = await fetchPendingSmsTransactions();
  const incoming = [...transactions, ...reviewTransactions];

  if (incoming.length === 0) {
    return {
      success: true,
      pulled: 0,
      added: 0,
      merged: 0,
      duplicatesPrevented: 0,
      reviewCount: 0,
    };
  }

  const existing = await getAllTransactions();
  const dedup = await deduplicateSmsBatch(incoming, existing);

  const unique = dedup.unique || [];
  const merged = dedup.merged || [];
  const duplicatesSkipped = dedup.duplicatesSkipped || 0;

  let added = 0;
  if (unique.length > 0) {
    const res = await addTransactions(unique);
    added = res.added || 0;
  }

  for (const m of merged) {
    await upsertMergedTransaction(m);
  }

  const ackIds = incoming.map((t) => t.id).filter(Boolean);
  await ackSmsTransactions(ackIds, duplicatesSkipped);

  if (added > 0 || merged.length > 0) {
    refreshDashboard();
  }

  return {
    success: true,
    pulled: incoming.length,
    added,
    merged: merged.length,
    duplicatesPrevented: duplicatesSkipped,
    reviewCount: reviewTransactions.length,
  };
}
