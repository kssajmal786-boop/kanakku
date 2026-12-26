"use strict";
/**
 * Financial SMS Pre-Filter
 * ─────────────────────────────────────────────────────────────────────────
 * Strictly distinguishes legitimate financial transaction alerts from:
 *   • OTPs / verification codes / MPIN / CVV / login alerts
 *   • Promotional / marketing / pre-approved loan / coupon offers
 *   • Personal conversations & non-financial notifications
 *   • Failed / declined transaction attempts (surfaced separately)
 *
 * Never assumes every SMS containing a currency amount is a transaction.
 * ─────────────────────────────────────────────────────────────────────────
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.filterFinancialSms = filterFinancialSms;
const sms_patterns_1 = require("./sms.patterns");
const OTP_SECURITY_PATTERNS = [
    /\botp\b/i,
    /\bone[\s-]?time[\s-]?(?:password|pin|code)\b/i,
    /\bverification\s+code\b/i,
    /\bsecurity\s+code\b/i,
    /\bdo\s+not\s+share\b/i,
    /\bvalid\s+for\s+\d+\s*(?:min|sec|minute|second)/i,
    /\bcvv\b/i,
    /\bmpin\b/i,
    /\bpasscode\b/i,
    /\blogin\s+(?:alert|attempt|otp)\b/i,
    /\breset\s+password\b/i,
    /\bsecret\s+code\b/i,
    /\b2fa\b/i,
];
const PROMOTIONAL_PATTERNS = [
    /\bpre[\s-]?approved\b/i,
    /\bapply\s+now\b/i,
    /\bflat\s+(?:\d+%|rs\.?|₹|inr)/i,
    /\bup\s*to\s+(?:\d+%|rs\.?|₹|inr)/i,
    /\bdiscount\b/i,
    /\bcoupon\b/i,
    /\bpromo\s*code\b/i,
    /\boffer\s+(?:valid|expires|ends|exclusively)\b/i,
    /\bspecial\s+offer\b/i,
    /\bcongratulations\b.*?\b(?:win|won|eligible|loan|card|offer)\b/i,
    /\bexclusive\s+(?:deal|offer|loan|reward)\b/i,
    /\bavail\s+(?:now|loan|offer)\b/i,
    /\binstant\s+(?:personal\s+)?loan\b/i,
    /\bcredit\s+limit\s+increase\b/i,
    /\bzero\s+(?:annual\s+)?fee\b/i,
    /\bsubscribe\s+now\b/i,
    /\bunsubscribe\b/i,
    /\bshop\s+now\b/i,
    /\bbuy\s+now\b/i,
    /\buse\s+code\b/i,
    /\bget\s+(?:rs\.?|₹|inr|\d+%)\s*cashback\b/i,
    /\bwin\s+(?:rs\.?|₹|inr|upto)\b/i,
    /\bemi\s+available\b/i,
    /\bconvert\s+(?:to|into)\s+emi\b/i,
    /\bbill\s+(?:is\s+)?due\s+(?:on|in)\b/i,
    /\breminder\s*:\s*(?:your\s+)?(?:bill|emi|payment)\s+is\s+due\b/i,
    /\bt&c\s*apply\b/i,
];
const FAILED_TRANSACTION_PATTERNS = [
    /\b(?:transaction|txn|payment)\s+(?:failed|declined|unsuccessful|rejected)\b/i,
    /\b(?:failed|declined|unsuccessful)\s+(?:transaction|txn|payment|debit)\b/i,
    /\bcould\s+not\s+be\s+(?:completed|processed)\b/i,
    /\binsufficient\s+(?:funds|balance)\b/i,
    /\bincorrect\s+(?:pin|mpin|upi\s*pin)\b/i,
    /\blimit\s+exceeded\b/i,
    /\btransaction\s+(?:was\s+)?cancelled\b/i,
    /\bpayment\s+has\s+failed\b/i,
];
const AMOUNT_PRESENCE_PATTERN = /(?:₹|rs\.?|inr\.?)\s*[\d,]+(?:\.\d{1,2})?|[\d,]+(?:\.\d{1,2})?\s*(?:₹|rs\.?|inr)/i;
const TRANSACTION_VERB_PATTERNS = [
    /\bdebited\b/i,
    /\bcredited\b/i,
    /\bspent\b/i,
    /\bpaid\b/i,
    /\bwithdrawn\b/i,
    /\brefund(?:ed)?\b/i,
    /\brevers(?:ed|al)\b/i,
    /\bdeposited\b/i,
    /\bpurchase\s+(?:at|of|on|worth)\b/i,
    /\bused\s+for\b.*?(?:rs\.?|₹|inr)/i,
    /\bsent\b.*?\b(?:via\s+upi|to|from)\b/i,
    /\breceived\b.*?\b(?:via\s+upi|from|in\s+(?:your\s+)?a\/c|in\s+(?:your\s+)?account)\b/i,
    /\bdeducted\b/i,
    /\bcharged\b/i,
    /\btransfer(?:red)?\b.*?\b(?:from|to|via)\b/i,
    /\b(?:dr|cr)\.?\s*(?:rs\.?|₹|inr)/i,
];
/**
 * Filter a single SMS message before parsing.
 * Pure, fast, deterministic — safe to mirror on Android before upload.
 */
function filterFinancialSms(sender, body) {
    const cleanSender = (sender || '').trim();
    const cleanBody = (body || '').trim();
    if (!cleanBody || cleanBody.length < 10) {
        return {
            classification: 'ignored',
            eligible: false,
            reason: 'empty_or_too_short',
            isKnownFinancialSender: false,
            detectedBankName: null,
        };
    }
    const { bankName, fromSenderHeader } = (0, sms_patterns_1.detectSmsBankName)(cleanSender, cleanBody);
    const commercialSender = (0, sms_patterns_1.isCommercialSenderHeader)(cleanSender);
    // 1. Hard reject OTP / security codes (even if from a known bank!)
    if (OTP_SECURITY_PATTERNS.some((re) => re.test(cleanBody))) {
        return {
            classification: 'ignored',
            eligible: false,
            reason: 'otp_or_security_message',
            isKnownFinancialSender: fromSenderHeader,
            detectedBankName: bankName,
        };
    }
    // 2. Reject promotional / marketing / loan offer messages
    const hasPromo = PROMOTIONAL_PATTERNS.some((re) => re.test(cleanBody));
    const hasStrongCompletedTxn = /\b(?:has\s+been|is|was)\s+(?:debited|credited|refunded|reversed|withdrawn)\b/i.test(cleanBody);
    if (hasPromo && !hasStrongCompletedTxn) {
        return {
            classification: 'ignored',
            eligible: false,
            reason: 'promotional_or_marketing',
            isKnownFinancialSender: fromSenderHeader,
            detectedBankName: bankName,
        };
    }
    // 3. Reject messages without any monetary amount
    if (!AMOUNT_PRESENCE_PATTERN.test(cleanBody)) {
        return {
            classification: 'ignored',
            eligible: false,
            reason: 'no_monetary_amount',
            isKnownFinancialSender: fromSenderHeader,
            detectedBankName: bankName,
        };
    }
    // 4. Reject personal phone numbers unless message clearly reads like a bank alert
    const hasTransactionVerb = TRANSACTION_VERB_PATTERNS.some((re) => re.test(cleanBody));
    if (!commercialSender && !fromSenderHeader && !hasStrongCompletedTxn) {
        return {
            classification: 'ignored',
            eligible: false,
            reason: 'non_financial_personal_sender',
            isKnownFinancialSender: false,
            detectedBankName: bankName,
        };
    }
    // 5. Separate failed / declined transactions (do NOT record as real money moved)
    if (FAILED_TRANSACTION_PATTERNS.some((re) => re.test(cleanBody))) {
        // Edge case: "failed txn reversed/refunded" is a real reversal/refund
        const isReversalCredit = /\b(?:reversed|refunded)\b/i.test(cleanBody) && /\bcredited|reversal\s+credited|has\s+been\s+reversed\b/i.test(cleanBody);
        if (!isReversalCredit) {
            return {
                classification: 'failed_transaction',
                eligible: false,
                reason: 'failed_or_declined_transaction',
                isKnownFinancialSender: fromSenderHeader,
                detectedBankName: bankName,
            };
        }
    }
    // 6. Require transaction action verb (not just any amount, e.g., balance-only alert)
    if (!hasTransactionVerb) {
        return {
            classification: 'ignored',
            eligible: false,
            reason: 'missing_transaction_verb',
            isKnownFinancialSender: fromSenderHeader,
            detectedBankName: bankName,
        };
    }
    return {
        classification: 'transaction',
        eligible: true,
        reason: 'eligible_financial_sms',
        isKnownFinancialSender: fromSenderHeader || !!bankName,
        detectedBankName: bankName,
    };
}
//# sourceMappingURL=sms.filter.js.map