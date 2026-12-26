/**
 * Transaction Deduplication Engine
 * ─────────────────────────────────────────────────────────────────────────
 * The same financial transaction can arrive through multiple sources:
 *   • Gmail alert email
 *   • Android SMS bank/UPI alert
 *   • Manual entry by the user
 *   • Uploaded receipt
 *   • Bank statement import (future)
 *
 * This engine:
 *   1. Applies hard gates so distinct transactions are NEVER wrongly merged
 *   2. Assigns a confidence score to each potential duplicate pair
 *   3. Provides a clear reason for each decision
 *   4. Exposes mergeTransactions() so matched cross-source records keep
 *      ALL sources (e.g. ['gmail', 'sms']) and best metadata from each
 *
 * Signal weights used:
 *   Source message ID    → 35 pts  (same gmailMessageId or smsHash)
 *   Reference (exact)    → 40 pts  (highest cross-source signal if present)
 *   Amount (exact)       → 35 pts
 *   Date (same day)      → 15 pts
 *   Timestamp proximity  → +10 pts (≤10 min) / +5 pts (≤2 hrs)
 *   Account suffix match → 15 pts  (same masked last-4 digits)
 *   Merchant (fuzzy)     → 15 pts
 *   Payment method       → 10 pts
 *
 * Thresholds:
 *   ≥ 85 pts → Definite duplicate   (confidence 1.0)
 *   ≥ 70 pts → Likely duplicate     (confidence 0.75 – 0.99, ONLY with strong backing signal)
 *   ≥ 50 pts → Possible duplicate   (confidence 0.50 – 0.74, review recommended)
 *   <  50 pts → Not a duplicate
 * ─────────────────────────────────────────────────────────────────────────
 */

import type {
  CanonicalTransaction,
  DeduplicationResult,
  TransactionSource,
} from '../types/transaction.types';
import { toDateOnly } from '../parsers/date.parser';

// ─── Signal scoring ───────────────────────────────────────────────────────────

const SIGNALS = {
  SOURCE_MESSAGE_ID: 35,
  REFERENCE_EXACT: 40,
  AMOUNT_EXACT: 35,
  DATE_SAME_DAY: 15,
  TIME_CLOSE_10M: 10,
  TIME_CLOSE_2H: 5,
  ACCOUNT_MATCH: 15,
  MERCHANT_FUZZY: 15,
  PAYMENT_METHOD: 10,
} as const;

const THRESHOLD_DEFINITE = 85;
const THRESHOLD_LIKELY = 70;
const THRESHOLD_POSSIBLE = 50;

const GENERIC_MERCHANT_NAMES = new Set([
  'upi', 'payment', 'transfer', 'debit', 'credit', 'transaction',
  'unknown', 'online', 'merchant', 'bank', 'card', 'wallet', 'upi payment',
  'bank transfer', 'atm', 'cash', 'expense', 'income', 'phonepe', 'gpay',
  'google pay', 'paytm', 'bhim',
]);

// ─── Fuzzy string match ───────────────────────────────────────────────────────

/**
 * Simple normalised edit-distance similarity [0, 1].
 * Sufficient for merchant names (no need for heavy libraries).
 */
function stringSimilarity(a: string, b: string): number {
  const s1 = a.toLowerCase().trim();
  const s2 = b.toLowerCase().trim();
  if (s1 === s2) return 1;
  if (s1.length === 0 || s2.length === 0) return 0;

  const longer = s1.length > s2.length ? s1 : s2;
  const shorter = s1.length > s2.length ? s2 : s1;

  if (longer.includes(shorter)) return 0.9; // One is a substring of the other

  // Levenshtein distance
  const dist = levenshtein(s1, s2);
  return 1 - dist / Math.max(s1.length, s2.length);
}

function levenshtein(a: string, b: string): number {
  const dp: number[][] = Array.from({ length: a.length + 1 }, (_, i) =>
    Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0))
  );
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }
  return dp[a.length][b.length];
}

// ─── Core comparison ──────────────────────────────────────────────────────────

interface ScoredSignal {
  name: string;
  points: number;
  matched: boolean;
}

function extractLast4(txn: CanonicalTransaction): string | null {
  const candidates = [
    txn.accountReference,
    txn.metadata?.accountSuffix as string | undefined,
    txn.metadata?.cardLast4 as string | undefined,
  ];
  for (const c of candidates) {
    if (!c) continue;
    const m = String(c).match(/(\d{4})$/);
    if (m) return m[1];
  }
  return null;
}

function hasExplicitTime(dateStr: string): boolean {
  return /T\d{2}:\d{2}/.test(dateStr) && !/T00:00:00(\.000)?Z?$/.test(dateStr);
}

function isGenericMerchant(name: string): boolean {
  return GENERIC_MERCHANT_NAMES.has(name.toLowerCase().trim());
}

function scoreTransactionPair(
  incoming: CanonicalTransaction,
  existing: CanonicalTransaction
): { score: number; signals: ScoredSignal[]; hasStrongBacking: boolean } {
  const signals: ScoredSignal[] = [];
  let score = 0;

  // Source message ID (Gmail message ID or SMS SHA-256 hash) — guaranteed unique
  const incomingMsgId = incoming.metadata?.gmailMessageId;
  const existingMsgId = existing.metadata?.gmailMessageId;
  const isGmailIdMatch = !!(incomingMsgId && existingMsgId && incomingMsgId === existingMsgId);

  const incomingSmsHash = incoming.metadata?.smsHash as string | undefined;
  const existingSmsHash = existing.metadata?.smsHash as string | undefined;
  const isSmsHashMatch = !!(incomingSmsHash && existingSmsHash && incomingSmsHash === existingSmsHash);

  const isSourceIdMatch = isGmailIdMatch || isSmsHashMatch;
  if (isSourceIdMatch) {
    score += SIGNALS.SOURCE_MESSAGE_ID;
    signals.push({
      name: isGmailIdMatch ? 'gmail_message_id' : 'sms_hash',
      points: SIGNALS.SOURCE_MESSAGE_ID,
      matched: true,
    });
  }

  // Reference number (exact match OR hard conflict)
  const inRef = incoming.reference?.trim().toUpperCase() || null;
  const exRef = existing.reference?.trim().toUpperCase() || null;
  const isRefMatch = !!(inRef && exRef && inRef === exRef);
  if (inRef && exRef && inRef !== exRef && !isSourceIdMatch) {
    // Hard gate: two distinct reference numbers mean two distinct transactions
    return { score: 0, signals, hasStrongBacking: false };
  }
  if (isRefMatch) {
    score += SIGNALS.REFERENCE_EXACT;
    signals.push({ name: 'reference_exact', points: SIGNALS.REFERENCE_EXACT, matched: true });
  }

  // Amount (exact match in paise, same currency)
  const isAmountMatch =
    incoming.amount === existing.amount &&
    (incoming.currency || 'INR') === (existing.currency || 'INR');
  if (isAmountMatch) {
    score += SIGNALS.AMOUNT_EXACT;
    signals.push({ name: 'amount_exact', points: SIGNALS.AMOUNT_EXACT, matched: true });
  }

  // Hard gate: different amounts can never be a duplicate (unless same email/SMS id)
  if (!isSourceIdMatch && !isAmountMatch) {
    return { score: 0, signals, hasStrongBacking: false };
  }

  // Hard gate: incompatible transaction types (e.g. debit vs credit/refund)
  if (
    !isSourceIdMatch &&
    incoming.type &&
    existing.type &&
    incoming.type !== existing.type
  ) {
    return { score: 0, signals, hasStrongBacking: false };
  }

  // Account suffix / masked account reference match or conflict
  const inLast4 = extractLast4(incoming);
  const exLast4 = extractLast4(existing);
  const isAccountMatch = !!(inLast4 && exLast4 && inLast4 === exLast4);
  if (inLast4 && exLast4 && inLast4 !== exLast4 && !isSourceIdMatch && !isRefMatch) {
    // Hard gate: clearly different bank accounts/cards
    return { score: 0, signals, hasStrongBacking: false };
  }
  if (isAccountMatch) {
    score += SIGNALS.ACCOUNT_MATCH;
    signals.push({ name: 'account_match', points: SIGNALS.ACCOUNT_MATCH, matched: true });
  }

  // Date & timestamp proximity
  const incomingDay = toDateOnly(incoming.date);
  const existingDay = toDateOnly(existing.date);
  let isCloseTimestamp = false;

  if (incomingDay === existingDay) {
    score += SIGNALS.DATE_SAME_DAY;
    signals.push({ name: 'date_same_day', points: SIGNALS.DATE_SAME_DAY, matched: true });

    if (hasExplicitTime(incoming.date) && hasExplicitTime(existing.date)) {
      const diffMs = Math.abs(new Date(incoming.date).getTime() - new Date(existing.date).getTime());
      if (diffMs <= 10 * 60 * 1000) {
        score += SIGNALS.TIME_CLOSE_10M;
        isCloseTimestamp = true;
        signals.push({ name: 'time_close_10m', points: SIGNALS.TIME_CLOSE_10M, matched: true });
      } else if (diffMs <= 2 * 60 * 60 * 1000) {
        score += SIGNALS.TIME_CLOSE_2H;
        signals.push({ name: 'time_close_2h', points: SIGNALS.TIME_CLOSE_2H, matched: true });
      }
    }
  } else {
    const dayDiffMs = Math.abs(new Date(incomingDay).getTime() - new Date(existingDay).getTime());
    const dayDiff = Math.round(dayDiffMs / (24 * 60 * 60 * 1000));
    if (dayDiff === 1 && isRefMatch) {
      // Bank email/SMS settlement can cross midnight when ref matches
      score += Math.round(SIGNALS.DATE_SAME_DAY * 0.6);
      signals.push({ name: 'date_adjacent_ref', points: Math.round(SIGNALS.DATE_SAME_DAY * 0.6), matched: true });
    } else if (dayDiff > 1 && !isSourceIdMatch && !isRefMatch) {
      score -= 15;
    }
  }

  // Merchant fuzzy match & conflict guard
  let isMerchantMatch = false;
  if (incoming.merchant && existing.merchant) {
    const inGeneric = isGenericMerchant(incoming.merchant);
    const exGeneric = isGenericMerchant(existing.merchant);
    const similarity = stringSimilarity(incoming.merchant, existing.merchant);

    if (!inGeneric && !exGeneric && similarity < 0.45 && !isSourceIdMatch && !isRefMatch) {
      // Hard gate: two clearly different specific merchants (e.g., Swiggy vs Zomato)
      return { score: 0, signals, hasStrongBacking: false };
    }

    if (similarity >= 0.75) {
      const pts = Math.round(SIGNALS.MERCHANT_FUZZY * similarity);
      score += pts;
      isMerchantMatch = !inGeneric && !exGeneric;
      signals.push({ name: 'merchant_fuzzy', points: pts, matched: true });
    }
  }

  // Payment method
  if (
    incoming.paymentMethod &&
    existing.paymentMethod &&
    incoming.paymentMethod !== 'unknown' &&
    incoming.paymentMethod === existing.paymentMethod
  ) {
    score += SIGNALS.PAYMENT_METHOD;
    signals.push({ name: 'payment_method', points: SIGNALS.PAYMENT_METHOD, matched: true });
  }

  const hasStrongBacking =
    isSourceIdMatch ||
    isRefMatch ||
    isMerchantMatch ||
    isAccountMatch ||
    isCloseTimestamp;

  return { score: Math.max(0, score), signals, hasStrongBacking };
}

// ─── Cross-Source Merge Helper ────────────────────────────────────────────────

/**
 * Merge a matched duplicate transaction into the existing canonical record,
 * preserving BOTH sources (e.g. ['gmail', 'sms']) and filling missing fields.
 * Never mutates either input.
 */
export function mergeTransactions(
  existing: CanonicalTransaction,
  incoming: CanonicalTransaction
): CanonicalTransaction {
  const sourceSet = new Set<TransactionSource>([
    ...(existing.sources ?? [existing.source]),
    ...(incoming.sources ?? [incoming.source]),
  ]);

  const incomingMoreConfident = (incoming.confidence ?? 0) > (existing.confidence ?? 0);

  const mergedMerchant =
    existing.merchant && incoming.merchant
      ? (isGenericMerchant(existing.merchant) && !isGenericMerchant(incoming.merchant)
          ? incoming.merchant
          : incomingMoreConfident && !isGenericMerchant(incoming.merchant)
            ? incoming.merchant
            : existing.merchant)
      : (existing.merchant || incoming.merchant || null);

  const mergedCategory =
    existing.category && existing.category !== 'uncategorized' && existing.category !== 'other'
      ? existing.category
      : (incoming.category || existing.category);

  const mergedPaymentMethod =
    existing.paymentMethod && existing.paymentMethod !== 'unknown'
      ? existing.paymentMethod
      : (incoming.paymentMethod || existing.paymentMethod);

  const mergedFromIds = Array.from(new Set([
    ...(existing.metadata?.mergedFromIds ?? []),
    ...(incoming.id !== existing.id ? [incoming.id] : []),
  ]));

  const tagSet = new Set<string>([
    ...(existing.tags ?? []),
    ...(incoming.tags ?? []),
  ]);

  return {
    ...existing,
    merchant: mergedMerchant,
    description:
      mergedMerchant && isGenericMerchant(existing.description)
        ? incoming.description
        : existing.description,
    category: mergedCategory,
    paymentMethod: mergedPaymentMethod,
    reference: existing.reference || incoming.reference || null,
    accountReference: existing.accountReference || incoming.accountReference || null,
    confidence: Math.max(existing.confidence ?? 0, incoming.confidence ?? 0),
    parseStatus:
      existing.parseStatus === 'success' || incoming.parseStatus === 'success'
        ? 'success'
        : existing.parseStatus,
    sources: Array.from(sourceSet),
    tags: Array.from(tagSet),
    metadata: {
      ...incoming.metadata,
      ...existing.metadata,
      gmailMessageId: existing.metadata?.gmailMessageId || incoming.metadata?.gmailMessageId,
      smsHash: existing.metadata?.smsHash || incoming.metadata?.smsHash,
      smsSenderHeader: existing.metadata?.smsSenderHeader || incoming.metadata?.smsSenderHeader,
      bankName: existing.metadata?.bankName || incoming.metadata?.bankName,
      accountSuffix: existing.metadata?.accountSuffix || incoming.metadata?.accountSuffix,
      cardLast4: existing.metadata?.cardLast4 || incoming.metadata?.cardLast4,
      upiVpa: existing.metadata?.upiVpa || incoming.metadata?.upiVpa,
      availableBalance: existing.metadata?.availableBalance ?? incoming.metadata?.availableBalance,
      mergedFromIds: mergedFromIds.length ? mergedFromIds : undefined,
      needsReview: false,
    },
  };
}

// ─── Public API ───────────────────────────────────────────────────────────────

/**
 * Check if a single incoming transaction is a duplicate of any existing one.
 */
export function checkDuplicate(
  incoming: CanonicalTransaction,
  existingTransactions: CanonicalTransaction[]
): DeduplicationResult {
  let bestScore = 0;
  let bestMatchId: string | null = null;
  let bestReason = '';
  let bestHasStrongBacking = false;

  for (const existing of existingTransactions) {
    // Skip if same ID (already deduplicated)
    if (existing.id === incoming.id) {
      return {
        isDuplicate: true,
        confidence: 1.0,
        matchedId: existing.id,
        reason: 'Identical transaction ID',
      };
    }

    const { score, signals, hasStrongBacking } = scoreTransactionPair(incoming, existing);

    if (score > bestScore) {
      bestScore = score;
      bestMatchId = existing.id;
      bestHasStrongBacking = hasStrongBacking;
      const matchedSignals = signals.filter((s) => s.matched).map((s) => s.name);
      bestReason = `Matched signals: ${matchedSignals.join(', ')} (score: ${score})`;
    }
  }

  if (bestScore >= THRESHOLD_DEFINITE && bestHasStrongBacking) {
    return {
      isDuplicate: true,
      confidence: 1.0,
      matchedId: bestMatchId,
      reason: bestReason,
    };
  }

  if (bestScore >= THRESHOLD_LIKELY && bestHasStrongBacking) {
    const confidence = 0.75 + ((Math.min(bestScore, THRESHOLD_DEFINITE) - THRESHOLD_LIKELY) / (THRESHOLD_DEFINITE - THRESHOLD_LIKELY)) * 0.24;
    return {
      isDuplicate: true,
      confidence: Math.min(0.99, confidence),
      matchedId: bestMatchId,
      reason: bestReason,
    };
  }

  if (bestScore >= THRESHOLD_POSSIBLE) {
    // Possible — flag for review, NEVER auto-merge
    const confidence = 0.5 + ((Math.min(bestScore, THRESHOLD_LIKELY) - THRESHOLD_POSSIBLE) / (THRESHOLD_LIKELY - THRESHOLD_POSSIBLE)) * 0.24;
    return {
      isDuplicate: false,
      confidence,
      matchedId: bestMatchId,
      reason: `Possible duplicate (score: ${bestScore}) — review recommended`,
    };
  }

  return {
    isDuplicate: false,
    confidence: 0,
    matchedId: null,
    reason: 'No duplicate found',
  };
}

/**
 * Deduplicate a batch of incoming transactions against each other
 * AND against an optional list of existing transactions, returning
 * updated merged records when cross-source duplicates match.
 */
export function deduplicateAndMergeBatch(
  incoming: CanonicalTransaction[],
  existing: CanonicalTransaction[] = []
): {
  unique: CanonicalTransaction[];
  merged: CanonicalTransaction[];
  possibleDuplicates: Array<{ incoming: CanonicalTransaction; matchedId: string; confidence: number; reason: string }>;
  duplicatesSkipped: number;
  duplicateDetails: Array<{ incomingId: string; reason: string; matchedId: string | null }>;
} {
  const accepted: CanonicalTransaction[] = [];
  const mergedMap = new Map<string, CanonicalTransaction>();
  const possibleDuplicates: Array<{ incoming: CanonicalTransaction; matchedId: string; confidence: number; reason: string }> = [];
  const duplicateDetails: Array<{ incomingId: string; reason: string; matchedId: string | null }> = [];
  let duplicatesSkipped = 0;

  const existingById = new Map<string, CanonicalTransaction>(
    existing.map((t) => [t.id, t])
  );

  for (const txn of incoming) {
    const vsExisting = checkDuplicate(txn, existing);
    if (vsExisting.isDuplicate && vsExisting.confidence >= 0.75 && vsExisting.matchedId) {
      const target = mergedMap.get(vsExisting.matchedId) || existingById.get(vsExisting.matchedId);
      if (target) {
        mergedMap.set(target.id, mergeTransactions(target, txn));
      }
      duplicatesSkipped++;
      duplicateDetails.push({ incomingId: txn.id, reason: vsExisting.reason, matchedId: vsExisting.matchedId });
      continue;
    }

    const vsBatch = checkDuplicate(txn, accepted);
    if (vsBatch.isDuplicate && vsBatch.confidence >= 0.75 && vsBatch.matchedId) {
      const idx = accepted.findIndex((t) => t.id === vsBatch.matchedId);
      if (idx >= 0) {
        accepted[idx] = mergeTransactions(accepted[idx], txn);
      }
      duplicatesSkipped++;
      duplicateDetails.push({ incomingId: txn.id, reason: vsBatch.reason, matchedId: vsBatch.matchedId });
      continue;
    }

    if (vsExisting.matchedId && vsExisting.confidence >= 0.5) {
      possibleDuplicates.push({
        incoming: txn,
        matchedId: vsExisting.matchedId,
        confidence: vsExisting.confidence,
        reason: vsExisting.reason,
      });
    }

    accepted.push({
      ...txn,
      sources: txn.sources && txn.sources.length > 0 ? txn.sources : [txn.source],
    });
  }

  return {
    unique: accepted,
    merged: Array.from(mergedMap.values()),
    possibleDuplicates,
    duplicatesSkipped,
    duplicateDetails,
  };
}

/**
 * Deduplicate a batch of incoming transactions against each other
 * AND against an optional list of existing transactions.
 *
 * Two-pass process:
 *   Pass 1: Check each incoming txn against existing (already stored) ones
 *   Pass 2: Check each incoming txn against others in the same batch
 *
 * Returns only the unique transactions.
 */
export function deduplicateBatch(
  incoming: CanonicalTransaction[],
  existing: CanonicalTransaction[] = []
): {
  unique: CanonicalTransaction[];
  duplicatesSkipped: number;
  duplicateDetails: Array<{ incomingId: string; reason: string; matchedId: string | null }>;
} {
  const accepted: CanonicalTransaction[] = [];
  const duplicateDetails: Array<{ incomingId: string; reason: string; matchedId: string | null }> = [];
  let duplicatesSkipped = 0;

  for (const txn of incoming) {
    // Check against already-stored transactions
    const vsExisting = checkDuplicate(txn, existing);
    if (vsExisting.isDuplicate && vsExisting.confidence >= 0.75) {
      duplicatesSkipped++;
      duplicateDetails.push({ incomingId: txn.id, reason: vsExisting.reason, matchedId: vsExisting.matchedId });
      continue;
    }

    // Check against already-accepted new transactions in this batch
    const vsBatch = checkDuplicate(txn, accepted);
    if (vsBatch.isDuplicate && vsBatch.confidence >= 0.75) {
      duplicatesSkipped++;
      duplicateDetails.push({ incomingId: txn.id, reason: vsBatch.reason, matchedId: vsBatch.matchedId });
      continue;
    }

    accepted.push(txn);
  }

  return { unique: accepted, duplicatesSkipped, duplicateDetails };
}
