import { getDB } from './db.js';
import { reconcileSubscriptionRows } from './subscriptionImports.js';
import { knownParty } from './transactionParty.js';

const norm = value => String(value || '').trim().toLowerCase().replace(/\s+/g, ' ');
const ref = t => norm(t.reference);
const sources = t => [...new Set([...(t.sources || []), t.source].filter(Boolean))];
function messageKeys(t) {
  const m = t.metadata || {};
  return [...new Set([...(m.importKeys || []),
    m.gmailMessageId && 'gmail:' + (m.gmailAccountId || '') + ':' + m.gmailMessageId,
    m.smsHash && 'sms:' + m.smsHash].filter(Boolean))];
}

// Gmail message IDs are scoped to a mailbox. Give imported ledger rows a
// stable local ID when the source account is known.
function scopeImportId(item) {
  const accountId = item.metadata?.gmailAccountId;
  if (item.source !== 'gmail' || !accountId || !item.id) return item;
  const prefix = 'gmail:' + encodeURIComponent(String(accountId)) + ':';
  return item.id.startsWith(prefix) ? item : { ...item, id: prefix + item.id };
}

function sourceRecords(transaction) {
  const m = transaction.metadata || {};
  if (Array.isArray(m.sourceRecords)) return m.sourceRecords;
  const rows = [];
  const add = (source, messageId, accountId) => rows.push({
    source, ...(messageId ? { messageId } : {}), ...(accountId ? { accountId } : {}),
    ...(source === 'gmail' && m.gmailAccountEmail ? { accountEmail: m.gmailAccountEmail } : {}),
    transactionId: transaction.id, date: transaction.date, amount: transaction.amount,
    currency: transaction.currency || 'INR', type: transaction.type,
    ...(transaction.reference ? { reference: transaction.reference } : {}),
  });
  if (m.gmailMessageId) add('gmail', m.gmailMessageId, m.gmailAccountId);
  if (m.smsHash) add('sms', m.smsHash);
  if (!rows.length) add(transaction.source || 'manual');
  return rows;
}

function combineSourceRecords(first, second) {
  const records = new Map();
  for (const row of [...sourceRecords(first), ...sourceRecords(second)]) {
    const key = [row.source, row.accountId || '', row.messageId || row.transactionId].join(':');
    if (!records.has(key)) records.set(key, row);
  }
  return [...records.values()];
}

// Amount alone never establishes a match. Different references or accounts
// keep otherwise similar payments separate.
export function compareImports(incoming, existing) {
  const incomingAccount = incoming.metadata?.gmailAccountId;
  const existingAccount = existing.metadata?.gmailAccountId;
  const differentMailboxes = incoming.source === 'gmail' && existing.source === 'gmail' &&
    incomingAccount && existingAccount && incomingAccount !== existingAccount;
  if (!differentMailboxes && incoming.id &&
      (incoming.id === existing.id || existing.metadata?.mergedFromIds?.includes(incoming.id))) return 'same';
  const keys = new Set(messageKeys(existing));
  if (messageKeys(incoming).some(k => keys.has(k))) return 'same';
  if (incoming.amount !== existing.amount || incoming.type !== existing.type ||
      (incoming.currency || 'INR') !== (existing.currency || 'INR')) return null;
  const account = t => norm(t.accountReference || t.metadata?.accountSuffix);
  if (account(incoming) && account(existing) && account(incoming) !== account(existing)) return null;
  if (ref(incoming) && ref(existing)) return ref(incoming) === ref(existing) ? 'reference' : null;
  if (String(incoming.date).slice(0, 10) !== String(existing.date).slice(0, 10)) return null;
  const merchant = t => norm(t.merchant || t.description);
  const sameMerchant = merchant(incoming) && merchant(incoming) === merchant(existing);
  const sameAccountMethod = account(incoming) && account(incoming) === account(existing) &&
    norm(incoming.paymentMethod) && norm(incoming.paymentMethod) === norm(existing.paymentMethod);
  return sameMerchant || sameAccountMethod ? 'possible' : null;
}

export function mergeImport(existing, incoming) {
  const party = knownParty(existing) || knownParty(incoming);
  return { ...existing, sources: [...new Set([...sources(existing), ...sources(incoming)])],
    merchant: party || existing.merchant || null,
    description: !knownParty(existing) && knownParty(incoming) ? incoming.description : existing.description,
    reference: existing.reference || incoming.reference || null,
    accountReference: existing.accountReference || incoming.accountReference || null,
    metadata: { ...incoming.metadata, ...existing.metadata,
      sourceRecords: combineSourceRecords(existing, incoming),
      importKeys: [...new Set([...messageKeys(existing), ...messageKeys(incoming)])],
      mergedFromIds: [...new Set([...(existing.metadata?.mergedFromIds || []),
        ...(incoming.metadata?.mergedFromIds || []), incoming.id].filter(id => id && id !== existing.id))] },
    updatedAt: new Date().toISOString() };
}

export async function importForReview(incoming) {
  return importTransactions(incoming, false);
}

// Automatic sync never asks the user to decide whether a payment happened.
// Ambiguous items stay out of the ledger and are counted in the sync result.
export async function importAutomatically(incoming, collectAcknowledgements = false) {
  return importTransactions(incoming, true, collectAcknowledgements);
}

async function importTransactions(incoming, automatic, collectAcknowledgements = false) {
  const db = getDB();
  return db.transaction('rw', db.transactions, db.transactionReviews, db.upcomingPayments, async () => {
    const all = await db.transactions.toArray();
    const existing = all.filter(t => !t.deletedAt);
    const queued = await db.transactionReviews.toArray();
    let added = 0, skipped = 0, merged = 0, review = 0, unresolved = 0;
    const acknowledgedIds = [];
    const acknowledge = item => { if (collectAcknowledgements && item.id) acknowledgedIds.push(item.id); };
    for (const original of incoming) {
      const item = automatic && original ? scopeImportId(original) : original;
      if (automatic && (!item?.id || !Number.isSafeInteger(item.amount) || item.amount <= 0 ||
          !['income', 'expense', 'transfer'].includes(item.type) || !/^\d{4}-\d{2}-\d{2}/.test(item.date || '') ||
          (['gmail', 'sms'].includes(item.source) && item.metadata?.sourceFactsVersion !== 1) ||
          item.needsReview || item.metadata?.needsReview || item.parseStatus === 'failed' ||
          (typeof item.confidence === 'number' && item.confidence < 0.65))) {
        unresolved++;
        continue;
      }
      if (!item?.id || !Number.isSafeInteger(item.amount) || item.amount <= 0) {
        throw new Error('Imported transaction is incomplete');
      }
      if (automatic) {
        const same = all.find(t => t.id === item.id || compareImports(item, t) === 'same');
        if (same) {
          // Refresh old parser labels only when the same source and core facts
          // agree. Preserve edited, deleted and multi-source records.
          const sameSource = same.source === item.source && ['gmail', 'sms'].includes(item.source);
          const sameFacts = same.amount === item.amount && same.type === item.type &&
            (same.currency || 'INR') === (item.currency || 'INR') &&
            String(same.date).slice(0, 10) === String(item.date).slice(0, 10);
          if (!sameFacts) { unresolved++; continue; }
          if (sameSource && sameFacts && !same.deletedAt && !same.updatedAt &&
              !same.metadata?.sourceFactsVersion && sources(same).length === 1) {
            const updated = { ...same, merchant: item.merchant || null, description: item.description,
              reference: item.reference || null, metadata: { ...same.metadata, sourceFactsVersion: 1 },
              updatedAt: new Date().toISOString() };
            await db.transactions.put(updated);
            const index = existing.findIndex(t => t.id === same.id);
            if (index >= 0) existing[index] = updated;
            merged++;
          } else skipped++;
          acknowledge(item);
          continue;
        }
      }
      if (all.some(t => t.id === item.id)) { skipped++; continue; }
      if (queued.some(q => compareImports(item, q.incoming) === 'same')) { skipped++; acknowledge(item); continue; }
      const matches = existing.map(t => ({ t, kind: compareImports(item, t) })).filter(m => m.kind);
      if (matches.some(m => m.kind === 'same')) { skipped++; acknowledge(item); continue; }
      const exact = matches.filter(m => m.kind === 'reference');
      if (exact.length === 1 && !item.metadata?.needsReview && !item.needsReview) {
        const result = mergeImport(exact[0].t, item);
        await db.transactions.put(result);
        existing[existing.findIndex(t => t.id === result.id)] = result;
        merged++;
        acknowledge(item);
      } else if (automatic && matches.length) {
        const record = { id: item.id, incoming: item, candidateIds: matches.map(m => m.t.id),
          createdAt: new Date().toISOString() };
        await db.transactionReviews.put(record);
        queued.push(record);
        review++;
        acknowledge(item);
      } else if (matches.length || item.metadata?.needsReview || item.needsReview) {
        const record = { id: item.id, incoming: item, candidateIds: matches.map(m => m.t.id),
          createdAt: new Date().toISOString() };
        await db.transactionReviews.put(record);
        queued.push(record);
        review++;
      } else {
        await db.transactions.add(item);
        existing.push(item);
        added++;
        acknowledge(item);
      }
    }
    await reconcileSubscriptionRows(db, existing, await db.upcomingPayments.toArray());
    return automatic ? { added, skipped, merged, review, unresolved,
      ...(collectAcknowledgements ? { acknowledgedIds } : {}) } : { added, skipped, merged, review };
  });
}

export async function getTransactionReviews() {
  const db = getDB();
  const rows = await db.transactionReviews.toArray();
  return Promise.all(rows.map(async row => ({ ...row,
    candidates: (await Promise.all(row.candidateIds.map(id => db.transactions.get(id)))).filter(t => t && !t.deletedAt) })));
}

export async function resolveTransactionReview(id, choice) {
  const db = getDB();
  return db.transaction('rw', db.transactions, db.transactionReviews, db.upcomingPayments, async () => {
    const row = await db.transactionReviews.get(id);
    if (!row) throw new Error('Review is no longer available');
    let saved;
    if (choice === 'separate') {
      saved = { ...row.incoming, needsReview: false,
        metadata: { ...row.incoming.metadata, needsReview: false } };
      await db.transactions.add(saved);
    } else {
      if (!row.candidateIds.includes(choice)) throw new Error('Choose a matching transaction');
      const target = await db.transactions.get(choice);
      if (!target || target.deletedAt || !compareImports(row.incoming, target)) throw new Error('Match has changed');
      saved = mergeImport(target, row.incoming);
      await db.transactions.put(saved);
    }
    await reconcileSubscriptionRows(db, [saved], await db.upcomingPayments.toArray());
    await db.transactionReviews.delete(id);
  });
}
