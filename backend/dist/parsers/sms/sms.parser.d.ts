/**
 * Modular SMS Transaction Parser
 * ─────────────────────────────────────────────────────────────────────────
 * Deterministic-first pipeline for Indian bank, UPI, card & wallet SMS alerts:
 *   1. Filter out OTPs, promos, personal chats, and failed attempts
 *   2. Compute non-sensitive SHA-256 dedup hash (raw SMS is NEVER persisted)
 *   3. Reuse existing amount, date, merchant, reference, account, balance &
 *      category parsers from backend/src/parsers/
 *   4. Detect debit / credit / refund / reversal / ATM transfer
 *   5. Assign confidence [0..1]; flag uncertain parses for user review
 *   6. Optional Gemini fallback ONLY when eligible financial SMS has low
 *      deterministic confidence (< 0.5) — NEVER sends OTPs or personal texts
 * ─────────────────────────────────────────────────────────────────────────
 */
import type { IncomingSmsMessage, SmsBatchParseSummary, SmsParseResult } from '../../types/sms.types';
export declare function sanitizeSenderHeader(sender: string): string;
/**
 * Compute deterministic SHA-256 hash of a financial SMS so repeated syncs
 * are idempotent without storing raw SMS bodies on the server.
 */
export declare function computeSmsHash(msg: IncomingSmsMessage): string;
export declare function parseSmsMessage(msg: IncomingSmsMessage): SmsParseResult;
export declare function parseSmsBatch(messages: IncomingSmsMessage[], options?: {
    useGeminiFallback?: boolean;
}): Promise<SmsBatchParseSummary>;
