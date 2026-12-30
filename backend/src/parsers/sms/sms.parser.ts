/**
 * Modular SMS Transaction Parser
 * ─────────────────────────────────────────────────────────────────────────
 * Deterministic-first pipeline for Indian bank, UPI, card & wallet SMS alerts:
 *   1. Filter out OTPs, promos, personal chats, and failed attempts
 *   2. Compute non-sensitive SHA-256 dedup hash (raw SMS is NEVER persisted)
 *   3. Reuse existing amount, date, merchant, reference, account, balance &
 *      category parsers from backend/src/parsers/
 *   4. Detect debit / credit / refund / reversal / ATM transfer
 *   5. Assign confidence [0..1]; leave uncertain parses out of automatic imports
 * ─────────────────────────────────────────────────────────────────────────
 */

import crypto from 'crypto';
import { v5 as uuidv5 } from 'uuid';

import { extractTransactionAmount, extractCounterparty, extractExplicitReference, factualDescription, hasDirectionEvidence } from '../transactionFacts';
import { extractDate, toDateOnly } from '../date.parser';
import {
  extractUpiVpa,
  extractAccountSuffix,
  extractAvailableBalance,
} from '../merchant.parser';
import { classifyCategory } from '../category.classifier';
import type { EmailClass } from '../classifier';
import { filterFinancialSms } from './sms.filter';
import { SMS_KIND_RULES, SMS_PAYMENT_METHOD_RULES } from './sms.patterns';
import type {
  CanonicalTransaction,
  PaymentMethod,
  SmsTransactionKind,
  TransactionType,
} from '../../types/transaction.types';
import type {
  IncomingSmsMessage,
  SmsBatchParseSummary,
  SmsParseResult,
} from '../../types/sms.types';

const TRANSACTION_ID_NAMESPACE = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';

// ─── Hashing & Normalization Helpers ──────────────────────────────────────────

export function sanitizeSenderHeader(sender: string): string {
  const clean = (sender || 'UNKNOWN').trim().toUpperCase();
  // Mask raw phone numbers if one ever slips through
  if (/^\+?\d{10,15}$/.test(clean.replace(/[\s\-]/g, ''))) {
    return 'REDACTED_NUMBER';
  }
  return clean.substring(0, 32);
}

/**
 * Compute deterministic SHA-256 hash of a financial SMS so repeated syncs
 * are idempotent without storing raw SMS bodies on the server.
 */
export function computeSmsHash(msg: IncomingSmsMessage): string {
  if (msg.clientHash && /^[a-f0-9]{64}$/i.test(msg.clientHash)) {
    return msg.clientHash.toLowerCase();
  }
  const normalizedBody = (msg.body || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const sender = sanitizeSenderHeader(msg.sender);
  const tsIso = normalizeTimestamp(msg.timestamp);
  const day = tsIso.substring(0, 10);
  return crypto
    .createHash('sha256')
    .update(`${sender}|${day}|${normalizedBody}`)
    .digest('hex');
}

function normalizeTimestamp(ts: string | number | undefined): string {
  if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
    return new Date(ts).toISOString();
  }
  if (typeof ts === 'string' && ts.trim()) {
    const d = new Date(ts);
    if (!isNaN(d.getTime())) return d.toISOString();
  }
  return new Date().toISOString();
}

function formatMaskedAccountRef(suffix: string | null): string | null {
  if (!suffix) return null;
  const digits = suffix.replace(/\D/g, '').slice(-4);
  return digits.length === 4 ? `XXXX${digits}` : null;
}

// ─── Kind & Payment Method Detection ──────────────────────────────────────────

function detectSmsKind(body: string): {
  kind: SmsTransactionKind;
  type: TransactionType;
  confidenceBoost: number;
} | null {
  let best: { kind: SmsTransactionKind; type: TransactionType; weight: number } | null = null;

  for (const rule of SMS_KIND_RULES) {
    if (rule.patterns.some((re) => re.test(body))) {
      if (!best || rule.weight > best.weight) {
        best = { kind: rule.kind, type: rule.canonicalType, weight: rule.weight };
      }
    }
  }

  if (!best) return null;
  return {
    kind: best.kind,
    type: best.type,
    confidenceBoost: best.weight >= 11 ? 0.92 : 0.85,
  };
}

function detectPaymentMethod(body: string): PaymentMethod {
  for (const rule of SMS_PAYMENT_METHOD_RULES) {
    if (rule.patterns.some((re) => re.test(body))) {
      return rule.method;
    }
  }
  return 'unknown';
}

function mapToEmailClass(kind: SmsTransactionKind, method: PaymentMethod): EmailClass {
  if (method === 'atm') return 'atm_withdrawal';
  if (method === 'upi') return kind === 'debit' ? 'upi_debit' : 'upi_credit';
  if (method === 'card') return kind === 'debit' ? 'card_debit' : 'card_credit';
  if (kind === 'debit') return 'bank_debit';
  return 'bank_credit';
}

// ─── Main Deterministic Parser ────────────────────────────────────────────────

export function parseSmsMessage(msg: IncomingSmsMessage): SmsParseResult {
  const senderHeader = sanitizeSenderHeader(msg.sender);
  const smsHash = computeSmsHash(msg);
  const body = (msg.body || '').trim();

  // 1. Strict pre-filter
  const filter = filterFinancialSms(msg.sender, body);
  if (filter.classification === 'ignored') {
    return {
      success: false,
      smsHash,
      senderHeader,
      status: 'ignored',
      reason: filter.reason,
      transaction: null,
    };
  }
  if (filter.classification === 'failed_transaction') {
    return {
      success: false,
      smsHash,
      senderHeader,
      status: 'failed_txn',
      reason: filter.reason,
      transaction: null,
      kind: 'failed',
    };
  }

  // 2. Amount
  const amountResult = extractTransactionAmount(body);
  if (!amountResult) {
    return {
      success: false,
      smsHash,
      senderHeader,
      status: 'parse_error',
      reason: 'could_not_extract_amount',
      transaction: null,
    };
  }

  // 3. Kind & canonical type
  const kindInfo = detectSmsKind(body);
  if (!kindInfo || !hasDirectionEvidence(body, kindInfo.type)) {
    return {
      success: false,
      smsHash,
      senderHeader,
      status: 'parse_error',
      reason: 'ambiguous_transaction_direction',
      transaction: null,
    };
  }

  // 4. Payment method (ATM withdrawals MUST be transfer, never expense)
  const paymentMethod = detectPaymentMethod(body);
  const canonicalType: TransactionType = paymentMethod === 'atm' ? 'transfer' : kindInfo.type;

  // 5. Date & time (prefer body date, fall back to SMS timestamp)
  const msgTimestampIso = normalizeTimestamp(msg.timestamp);
  const extractedDate = extractDate(body);
  const date = extractedDate ?? msgTimestampIso;

  // 6. Merchant, VPA, reference, account suffix, available balance
  const emailClass = mapToEmailClass(kindInfo.kind, paymentMethod);
  const merchant = extractCounterparty(body, canonicalType);
  const upiVpa = extractUpiVpa(body);
  const reference = extractExplicitReference(body);
  const accountSuffix = extractAccountSuffix(body);
  const accountReference = formatMaskedAccountRef(accountSuffix);
  const availableBalance = extractAvailableBalance(body);

  // 7. Description & category
  const description = factualDescription(canonicalType, merchant, paymentMethod);

  const rawCategory = classifyCategory({
    emailClass,
    merchant,
    description,
    body,
    type: canonicalType,
  });
  const category =
    kindInfo.kind === 'refund' || kindInfo.kind === 'reversal'
      ? 'refund'
      : rawCategory;

  // 8. Confidence score
  let confidence = kindInfo.confidenceBoost;
  if (filter.isKnownFinancialSender) confidence += 0.05;
  else confidence -= 0.15;
  if (paymentMethod !== 'unknown') confidence += 0.03;
  else confidence -= 0.12;
  if (merchant) confidence += 0.03;
  if (reference) confidence += 0.04;
  if (accountSuffix) confidence += 0.03;
  if (!extractedDate) confidence -= 0.03;
  confidence = Math.max(0.1, Math.min(0.99, Number(confidence.toFixed(2))));

  const needsReview = confidence < 0.65;
  const parseStatus = needsReview ? 'partial' : 'success';

  // 9. Deterministic UUID v5 ID
  const id = uuidv5(
    `sms:${smsHash}:${amountResult.amountPaise}:${toDateOnly(date)}:${paymentMethod}`,
    TRANSACTION_ID_NAMESPACE
  );

  const tags = ['sms'];
  if (paymentMethod !== 'unknown') tags.push(paymentMethod);
  if (kindInfo.kind === 'refund') tags.push('refund');
  if (kindInfo.kind === 'reversal') tags.push('reversal');
  if (paymentMethod === 'atm') tags.push('cash-out');

  const transaction: CanonicalTransaction = {
    id,
    date,
    amount: amountResult.amountPaise,
    currency: 'INR',
    type: canonicalType,
    category,
    paymentMethod,
    source: 'sms',
    sources: ['sms'],
    accountReference,
    description,
    merchant,
    reference,
    createdAt: new Date().toISOString(),
    linkedTxnId: null,
    confidence,
    parseStatus,
    rawAmount: amountResult.rawAmount,
    tags,
    metadata: {
      sourceFactsVersion: 1,
      smsHash,
      smsSenderHeader: senderHeader,
      smsTransactionKind: kindInfo.kind,
      bankName: filter.detectedBankName ?? undefined,
      cardLast4: paymentMethod === 'card' ? (accountSuffix ?? undefined) : undefined,
      accountSuffix: accountSuffix ?? undefined,
      upiVpa: upiVpa ?? undefined,
      availableBalance: availableBalance ?? undefined,
      extractionMethod: 'sms_regex',
      needsReview,
    },
  };

  return {
    success: true,
    smsHash,
    senderHeader,
    status: needsReview ? 'review' : 'parsed',
    transaction,
    kind: kindInfo.kind,
    confidence,
  };
}

// ─── Batch Parser ─────────────────────────────────────────────────────────────

export async function parseSmsBatch(
  messages: IncomingSmsMessage[],
  _options: { useGeminiFallback?: boolean } = {}
): Promise<SmsBatchParseSummary> {
  const parsed: CanonicalTransaction[] = [];
  const review: CanonicalTransaction[] = [];
  const parseErrors: SmsBatchParseSummary['parseErrors'] = [];
  const hashesToRecord: SmsBatchParseSummary['hashesToRecord'] = [];
  let ignoredCount = 0;
  let failedTxnCount = 0;

  for (const msg of messages) {
    const result = parseSmsMessage(msg);

    if (result.status === 'ignored') {
      ignoredCount++;
      hashesToRecord.push({ smsHash: result.smsHash, status: 'ignored', transactionId: null });
      continue;
    }

    if (result.status === 'failed_txn') {
      failedTxnCount++;
      hashesToRecord.push({ smsHash: result.smsHash, status: 'skipped', transactionId: null });
      continue;
    }

    if (result.status === 'parse_error' || !result.transaction) {
      parseErrors.push({
        smsHash: result.smsHash,
        senderHeader: result.senderHeader,
        reason: result.reason || 'unknown_parse_error',
      });
      hashesToRecord.push({ smsHash: result.smsHash, status: 'failed', transactionId: null });
      continue;
    }

    if (result.status === 'review') {
      review.push(result.transaction);
    } else {
      parsed.push(result.transaction);
    }
    hashesToRecord.push({
      smsHash: result.smsHash,
      status: 'processed',
      transactionId: result.transaction.id,
    });
  }

  return {
    parsed,
    review,
    ignoredCount,
    failedTxnCount,
    parseErrors,
    hashesToRecord,
  };
}
