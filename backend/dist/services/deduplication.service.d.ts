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
import type { CanonicalTransaction, DeduplicationResult } from '../types/transaction.types';
/**
 * Merge a matched duplicate transaction into the existing canonical record,
 * preserving BOTH sources (e.g. ['gmail', 'sms']) and filling missing fields.
 * Never mutates either input.
 */
export declare function mergeTransactions(existing: CanonicalTransaction, incoming: CanonicalTransaction): CanonicalTransaction;
/**
 * Check if a single incoming transaction is a duplicate of any existing one.
 */
export declare function checkDuplicate(incoming: CanonicalTransaction, existingTransactions: CanonicalTransaction[]): DeduplicationResult;
/**
 * Deduplicate a batch of incoming transactions against each other
 * AND against an optional list of existing transactions, returning
 * updated merged records when cross-source duplicates match.
 */
export declare function deduplicateAndMergeBatch(incoming: CanonicalTransaction[], existing?: CanonicalTransaction[]): {
    unique: CanonicalTransaction[];
    merged: CanonicalTransaction[];
    possibleDuplicates: Array<{
        incoming: CanonicalTransaction;
        matchedId: string;
        confidence: number;
        reason: string;
    }>;
    duplicatesSkipped: number;
    duplicateDetails: Array<{
        incomingId: string;
        reason: string;
        matchedId: string | null;
    }>;
};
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
export declare function deduplicateBatch(incoming: CanonicalTransaction[], existing?: CanonicalTransaction[]): {
    unique: CanonicalTransaction[];
    duplicatesSkipped: number;
    duplicateDetails: Array<{
        incomingId: string;
        reason: string;
        matchedId: string | null;
    }>;
};
