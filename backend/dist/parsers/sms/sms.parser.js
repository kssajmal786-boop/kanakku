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
 *   5. Assign confidence [0..1]; flag uncertain parses for user review
 *   6. Optional Gemini fallback ONLY when eligible financial SMS has low
 *      deterministic confidence (< 0.5) — NEVER sends OTPs or personal texts
 * ─────────────────────────────────────────────────────────────────────────
 */
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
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
const amount_parser_1 = require("../amount.parser");
const date_parser_1 = require("../date.parser");
const merchant_parser_1 = require("../merchant.parser");
const category_classifier_1 = require("../category.classifier");
const sms_filter_1 = require("./sms.filter");
const sms_patterns_1 = require("./sms.patterns");
const logger_1 = require("../../utils/logger");
const config_1 = require("../../config");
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
function extractSmsMerchant(body, emailClass) {
    // Additional SMS-specific concise patterns before falling back to email patterns
    const smsPatterns = [
        /\b(?:at|@)\s+([A-Za-z0-9][A-Za-z0-9 ._'\-&*]{1,40}?)(?:\s+(?:on|via|ref|avl|bal|using|for|info|upi)\b|[.,;\n]|$)/i,
        /\b(?:paid\s+to|sent\s+to|trf\s+to|to\s+vpa|to)\s+([A-Za-z0-9][A-Za-z0-9 ._'\-&@]{1,45}?)(?:\s+(?:on|via|ref|upi|avl|bal|not|if|call)\b|[.,;\n]|$)/i,
        /\b(?:from|by)\s+([A-Za-z0-9][A-Za-z0-9 ._'\-&@]{1,45}?)(?:\s+(?:on|via|ref|upi|avl|bal|not|if|to\s+your)\b|[.,;\n]|$)/i,
        /\binfo\s*[:\-]\s*upi\/[\dA-Za-z]+\/([A-Za-z0-9 ._'\-&]{2,40})/i,
    ];
    for (const re of smsPatterns) {
        const match = body.match(re);
        if (match?.[1]) {
            const cleaned = match[1]
                .replace(/[*_]+/g, '')
                .replace(/\s+/g, ' ')
                .trim()
                .replace(/^(?:payment\s+to|received\s+from|a\/c|account)\s+/i, '')
                .trim();
            if (cleaned.length >= 2 &&
                !/^(?:your|the|a\/c|xx\d+|x{2,}\d+|upi|rs\.?|inr|\d+)$/i.test(cleaned)) {
                return cleaned.substring(0, 60);
            }
        }
    }
    return (0, merchant_parser_1.extractMerchant)(body, emailClass);
}
function buildSmsDescription(params) {
    const { kind, method, merchant, bankName } = params;
    if (method === 'atm')
        return 'ATM Cash Withdrawal';
    if (kind === 'refund')
        return merchant ? `Refund from ${merchant}` : 'Refund received';
    if (kind === 'reversal')
        return merchant ? `Reversal from ${merchant}` : 'Transaction reversal';
    if (kind === 'credit') {
        if (merchant)
            return `Received from ${merchant}`;
        return bankName ? `${bankName} Credit` : 'Account credit';
    }
    if (merchant)
        return `Payment to ${merchant}`;
    if (method === 'upi')
        return 'UPI payment';
    if (method === 'card')
        return 'Card purchase';
    return bankName ? `${bankName} Debit` : 'Account debit';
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
    const amountResult = (0, amount_parser_1.extractAmount)(body);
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
    if (!kindInfo) {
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
    const merchant = extractSmsMerchant(body, emailClass);
    const upiVpa = (0, merchant_parser_1.extractUpiVpa)(body);
    const reference = (0, merchant_parser_1.extractReference)(body);
    const accountSuffix = (0, merchant_parser_1.extractAccountSuffix)(body);
    const accountReference = formatMaskedAccountRef(accountSuffix);
    const availableBalance = (0, merchant_parser_1.extractAvailableBalance)(body);
    // 7. Description & category
    const description = buildSmsDescription({
        kind: kindInfo.kind,
        method: paymentMethod,
        merchant,
        bankName: filter.detectedBankName,
    });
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
    else
        confidence -= 0.08;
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
// ─── Optional AI Fallback (Strictly Financial Alerts Only) ────────────────────
async function tryGeminiFallbackForAmbiguousSms(msg, deterministic) {
    // Privacy guard: NEVER send ignored, OTP, promo, or personal messages to Gemini
    if (deterministic.status !== 'parse_error' && (deterministic.confidence ?? 0) >= 0.5) {
        return deterministic;
    }
    const filter = (0, sms_filter_1.filterFinancialSms)(msg.sender, msg.body);
    if (!filter.eligible)
        return deterministic;
    if (!config_1.config.gemini.isAvailable)
        return deterministic;
    try {
        const { GoogleGenAI } = await Promise.resolve().then(() => __importStar(require('@google/genai')));
        const ai = new GoogleGenAI({ apiKey: config_1.config.gemini.apiKey });
        const prompt = `Extract transaction details from this single bank/UPI alert SMS as strict JSON only (no markdown):
Sender header: ${deterministic.senderHeader}
Message: ${(msg.body || '').substring(0, 400)}

JSON keys: { "isTransaction": boolean, "transactionType": "debit"|"credit"|"refund"|"reversal"|"failed", "amount": number, "merchant": string|null, "paymentMethod": "upi"|"card"|"bank"|"atm"|"netbanking"|"unknown", "reference": string|null, "accountSuffix": string|null, "confidence": number }`;
        const response = await ai.models.generateContent({
            model: config_1.config.gemini.model,
            contents: prompt,
        });
        const text = (response.text || '').replace(/```json|```/g, '').trim();
        const parsed = JSON.parse(text);
        if (!parsed.isTransaction || !parsed.amount || parsed.amount <= 0) {
            return deterministic;
        }
        if (deterministic.transaction) {
            const merged = {
                ...deterministic.transaction,
                merchant: deterministic.transaction.merchant || parsed.merchant || null,
                reference: deterministic.transaction.reference || parsed.reference || null,
                paymentMethod: deterministic.transaction.paymentMethod !== 'unknown'
                    ? deterministic.transaction.paymentMethod
                    : (parsed.paymentMethod || 'unknown'),
                accountReference: deterministic.transaction.accountReference ||
                    formatMaskedAccountRef(parsed.accountSuffix ?? null),
                confidence: Math.max(deterministic.transaction.confidence, Math.min(0.8, parsed.confidence ?? 0.65)),
                metadata: {
                    ...deterministic.transaction.metadata,
                    extractionMethod: 'sms_gemini',
                },
            };
            return {
                ...deterministic,
                success: true,
                status: merged.confidence < 0.65 ? 'review' : 'parsed',
                transaction: merged,
                confidence: merged.confidence,
            };
        }
        return deterministic;
    }
    catch (err) {
        logger_1.logger.warn('SMS Gemini fallback failed; retaining deterministic result', {
            senderHeader: deterministic.senderHeader,
            error: err.message,
        });
        return deterministic;
    }
}
// ─── Batch Parser ─────────────────────────────────────────────────────────────
async function parseSmsBatch(messages, options = {}) {
    const parsed = [];
    const review = [];
    const parseErrors = [];
    const hashesToRecord = [];
    let ignoredCount = 0;
    let failedTxnCount = 0;
    for (const msg of messages) {
        let result = parseSmsMessage(msg);
        if (options.useGeminiFallback &&
            (result.status === 'parse_error' || result.status === 'review')) {
            result = await tryGeminiFallbackForAmbiguousSms(msg, result);
        }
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