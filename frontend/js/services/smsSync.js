import { fetchPendingSmsTransactions, ackSmsTransactions, parseSmsPreview } from './apiClient.js';
import { importAutomatically } from './transactionReview.js';
import { refreshDashboard } from './dashboardService.js';

export async function syncPendingSmsTransactions() {
  const { transactions = [], reviewTransactions = [] } = await fetchPendingSmsTransactions();
  const incoming = [...transactions, ...reviewTransactions.map(t => ({ ...t, needsReview: true }))];
  const result = await importAutomatically(incoming, true);
  // Acknowledge saved or locally queued records. Leave other alerts pending.
  if (result.acknowledgedIds.length) await ackSmsTransactions(result.acknowledgedIds, result.skipped);
  if (result.added || result.merged) refreshDashboard();
  return { success: true, pulled: incoming.length, added: result.added, merged: result.merged,
    duplicatesPrevented: result.skipped, reviewCount: result.review, unresolved: result.unresolved };
}

export async function importPastedSmsMessages(messages) {
  if (!Array.isArray(messages) || !messages.length) throw new Error('Please paste at least one SMS alert message.');
  const parsed = await parseSmsPreview(messages, false);
  const incoming = [...(parsed.transactions || []),
    ...(parsed.reviewTransactions || []).map(t => ({ ...t, needsReview: true }))];
  const result = await importAutomatically(incoming);
  if (result.added || result.merged) refreshDashboard();
  return { success: true, detected: incoming.length, added: result.added, merged: result.merged,
    duplicatesPrevented: result.skipped, reviewCount: result.review, unresolved: result.unresolved,
    ignoredCount: parsed.ignoredCount || 0, failedTxnCount: parsed.failedTxnCount || 0,
    parseErrors: parsed.parseErrors?.length || 0 };
}
