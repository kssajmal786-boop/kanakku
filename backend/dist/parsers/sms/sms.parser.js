"use strict";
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
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.sanitizeSenderHeader = sanitizeSenderHeader;
exports.computeSmsHash = computeSmsHash;
exports.parseSmsMessage = parseSmsMessage;
exports.parseSmsBatch = parseSmsBatch;
const crypto_1 = __importDefault(require("crypto"));
const uuid_1 = require("uuid");
const transactionFacts_1 = require("../transactionFacts");
const date_parser_1 = require("../date.parser");
const merchant_parser_1 = require("../merchant.parser");
const category_classifier_1 = require("../category.classifier");
const sms_filter_1 = require("./sms.filter");
const sms_patterns_1 = require("./sms.patterns");
const TRANSACTION_ID_NAMESPACE = '6ba7b810-9dad-11d1-80b4-00c04fd430c8';
// ─── Hashing & Normalization Helpers ──────────────────────────────────────────
function sanitizeSenderHeader(sender) {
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
function computeSmsHash(msg) {
    if (msg.clientHash && /^[a-f0-9]{64}$/i.test(msg.clientHash)) {
        return msg.clientHash.toLowerCase();
    }
    const normalizedBody = (msg.body || '').toLowerCase().replace(/\s+/g, ' ').trim();
    const sender = sanitizeSenderHeader(msg.sender);
    const tsIso = normalizeTimestamp(msg.timestamp);
    const day = tsIso.substring(0, 10);
    return crypto_1.default
        .createHash('sha256')
        .update(`${sender}|${day}|${normalizedBody}`)
        .digest('hex');
}
function normalizeTimestamp(ts) {
    if (typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
        return new Date(ts).toISOString();
    }
    if (typeof ts === 'string' && ts.trim()) {
        const d = new Date(ts);
        if (!isNaN(d.getTime()))
            return d.toISOString();
    }
    return new Date().toISOString();
}
function formatMaskedAccountRef(suffix) {
    if (!suffix)
        return null;
    const digits = suffix.replace(/\D/g, '').slice(-4);
    return digits.length === 4 ? `XXXX${digits}` : null;
}
// ─── Kind & Payment Method Detection ──────────────────────────────────────────
function detectSmsKind(body) {
    let best = null;
    for (const rule of sms_patterns_1.SMS_KIND_RULES) {
        if (rule.patterns.some((re) => re.test(body))) {
            if (!best || rule.weight > best.weight) {
                best = { kind: rule.kind, type: rule.canonicalType, weight: rule.weight };
            }
        }
    }
    if (!best)
        return null;
    return {
        kind: best.kind,
        type: best.type,
        confidenceBoost: best.weight >= 11 ? 0.92 : 0.85,
    };
}
function detectPaymentMethod(body) {
    for (const rule of sms_patterns_1.SMS_PAYMENT_METHOD_RULES) {
        if (rule.patterns.some((re) => re.test(body))) {
            return rule.method;
        }
    }
    return 'unknown';
}
function mapToEmailClass(kind, method) {
    if (method === 'atm')
        return 'atm_withdrawal';
    if (method === 'upi')
        return kind === 'debit' ? 'upi_debit' : 'upi_credit';
    if (method === 'card')
        return kind === 'debit' ? 'card_debit' : 'card_credit';
    if (kind === 'debit')
        return 'bank_debit';
    return 'bank_credit';
}
// ─── Main Deterministic Parser ────────────────────────────────────────────────
function parseSmsMessage(msg) {
    const senderHeader = sanitizeSenderHeader(msg.sender);
    const smsHash = computeSmsHash(msg);
    const body = (msg.body || '').trim();
    // 1. Strict pre-filter
    const filter = (0, sms_filter_1.filterFinancialSms)(msg.sender, body);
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
    const amountResult = (0, transactionFacts_1.extractTransactionAmount)(body);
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
    if (!kindInfo || !(0, transactionFacts_1.hasDirectionEvidence)(body, kindInfo.type)) {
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
    const canonicalType = paymentMethod === 'atm' ? 'transfer' : kindInfo.type;
    // 5. Date & time (prefer body date, fall back to SMS timestamp)
    const msgTimestampIso = normalizeTimestamp(msg.timestamp);
    const extractedDate = (0, date_parser_1.extractDate)(body);
    const date = extractedDate ?? msgTimestampIso;
    // 6. Merchant, VPA, reference, account suffix, available balance
    const emailClass = mapToEmailClass(kindInfo.kind, paymentMethod);
    const merchant = (0, transactionFacts_1.extractCounterparty)(body, canonicalType);
    const upiVpa = (0, merchant_parser_1.extractUpiVpa)(body);
    const reference = (0, transactionFacts_1.extractExplicitReference)(body);
    const accountSuffix = (0, merchant_parser_1.extractAccountSuffix)(body);
    const accountReference = formatMaskedAccountRef(accountSuffix);
    const availableBalance = (0, merchant_parser_1.extractAvailableBalance)(body);
    // 7. Description & category
    const description = (0, transactionFacts_1.factualDescription)(canonicalType, merchant, paymentMethod);
    const rawCategory = (0, category_classifier_1.classifyCategory)({
        emailClass,
        merchant,
        description,
        body,
        type: canonicalType,
    });
    const category = kindInfo.kind === 'refund' || kindInfo.kind === 'reversal'
        ? 'refund'
        : rawCategory;
    // 8. Confidence score
    let confidence = kindInfo.confidenceBoost;
    if (filter.isKnownFinancialSender)
        confidence += 0.05;
    else
        confidence -= 0.15;
    if (paymentMethod !== 'unknown')
        confidence += 0.03;
    else
        confidence -= 0.12;
    if (merchant)
        confidence += 0.03;
    if (reference)
        confidence += 0.04;
    if (accountSuffix)
        confidence += 0.03;
    if (!extractedDate)
        confidence -= 0.03;
    confidence = Math.max(0.1, Math.min(0.99, Number(confidence.toFixed(2))));
    const needsReview = confidence < 0.65;
    const parseStatus = needsReview ? 'partial' : 'success';
    // 9. Deterministic UUID v5 ID
    const id = (0, uuid_1.v5)(`sms:${smsHash}:${amountResult.amountPaise}:${(0, date_parser_1.toDateOnly)(date)}:${paymentMethod}`, TRANSACTION_ID_NAMESPACE);
    const tags = ['sms'];
    if (paymentMethod !== 'unknown')
        tags.push(paymentMethod);
    if (kindInfo.kind === 'refund')
        tags.push('refund');
    if (kindInfo.kind === 'reversal')
        tags.push('reversal');
    if (paymentMethod === 'atm')
        tags.push('cash-out');
    const transaction = {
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
async function parseSmsBatch(messages, _options = {}) {
    const parsed = [];
    const review = [];
    const parseErrors = [];
    const hashesToRecord = [];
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
        }
        else {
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
//# sourceMappingURL=sms.parser.js.map