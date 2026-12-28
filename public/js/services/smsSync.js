import { fetchPendingSmsTransactions, ackSmsTransactions, parseSmsPreview } from './apiClient.js';
import { importForReview } from './transactionReview.js';
import { refreshDashboard } from './dashboardService.js';

export async function syncPendingSmsTransactions() {
  const { transactions = [], reviewTransactions = [] } = await fetchPendingSmsTransactions();
  const incoming = [...transactions, ...reviewTransactions.map(t => ({ ...t, needsReview: true }))];
  const result = await importForReview(incoming);
  // Acknowledge only after the local ledger and review queue have been saved.
  if (incoming.length) await ackSmsTransactions(incoming.map(t => t.id).filter(Boolean), result.skipped);
  if (result.added || result.merged || result.review) refreshDashboard();
  return { success: true, pulled: incoming.length, added: result.added, merged: result.merged,
    duplicatesPrevented: result.skipped, reviewCount: result.review };
}

export async function importPastedSmsMessages(messages) {
  if (!Array.isArray(messages) || !messages.length) throw new Error('Please paste at least one SMS alert message.');
  const parsed = await parseSmsPreview(messages, false);
  const incoming = [...(parsed.transactions || []),
    ...(parsed.reviewTransactions || []).map(t => ({ ...t, needsReview: true }))];
  const result = await importForReview(incoming);
  if (result.added || result.merged || result.review) refreshDashboard();
  return { success: true, detected: incoming.length, added: result.added, merged: result.merged,
    duplicatesPrevented: result.skipped, reviewCount: result.review,
    ignoredCount: parsed.ignoredCount || 0, failedTxnCount: parsed.failedTxnCount || 0,
    parseErrors: parsed.parseErrors?.length || 0 };
}
