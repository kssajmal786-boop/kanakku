"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.hasDirectionEvidence = hasDirectionEvidence;
exports.extractTransactionAmount = extractTransactionAmount;
exports.extractCounterparty = extractCounterparty;
exports.extractExplicitReference = extractExplicitReference;
exports.factualDescription = factualDescription;
const MONEY = /(?:₹|\bINR\.?|\bRs\.?)\s*([0-9][0-9,]*(?:\.\d{1,2})?)/gi;
const BALANCE = /\b(?:(?:available|avl\.?|closing|current|remaining|ledger|account)\s+)?bal(?:ance)?\.?\s*(?:is|:|of|=)?\s*(?:₹|INR\.?|Rs\.?)\s*[0-9][0-9,]*(?:\.\d{1,2})?/gi;
const MOVEMENT = /\b(?:debited|credited|spent|paid|charged|withdrawn|deducted|deposited|received|refunded|reversed|sent|used for (?:a )?transaction|(?:neft|imps|rtgs|upi)\s+(?:debit|credit))\b/i;
function hasDirectionEvidence(text, type) {
    if (type === 'income')
        return /\b(?:credited|received|deposited|refunded|reversed|(?:neft|imps|rtgs|upi)\s+credit)\b/i.test(text);
    return /\b(?:debited|spent|paid|charged|withdrawn|deducted|sent|used for (?:a )?transaction|(?:neft|imps|rtgs|upi)\s+debit)\b/i.test(text);
}
// A balance, fee breakdown or other amount must never be mistaken for the
// transaction amount. Multiple distinct unlabelled amounts remain unresolved.
function extractTransactionAmount(text) {
    const cleaned = text.replace(BALANCE, ' ');
    if (!MOVEMENT.test(cleaned))
        return null;
    const matches = [...cleaned.matchAll(MONEY)].map(m => ({
        amountPaise: Math.round(Number(m[1].replace(/,/g, '')) * 100),
        rawAmount: m[0].trim(),
    })).filter(m => Number.isSafeInteger(m.amountPaise) && m.amountPaise > 0);
    if (!matches.length || new Set(matches.map(m => m.amountPaise)).size !== 1)
        return null;
    return matches[0];
}
// Only copy an explicitly labelled counterparty from the alert. Bank names,
// account numbers, purposes and inferred names are not counterparties.
function extractCounterparty(text, type) {
    if (type === 'transfer')
        return null;
    const patterns = type === 'income' ? [
        /\b(?:sender|remitter|payer)\s*[:=-]\s*([^\r\n/;,]+)/i,
        /\b(?:received|payment received|credit received)\s+from\s+([^\r\n/;,]+)/i,
        /\bcredited\b[^\r\n]{0,65}?\bfrom\s+([^\r\n/;,]+)/i,
    ] : [
        /\b(?:merchant|payee|beneficiary|recipient)\s*[:=-]\s*([^\r\n/;,]+)/i,
        /\b(?:payment to|paid to|sent to|transferred to|transfer to|via upi to)\s*:?\s+([^\r\n/;,]+)/i,
        /\b(?:card|purchase|spent|charged)\b[^\r\n]{0,65}?\bat\s+([^\r\n/;,]+)/i,
        ...(/\b(?:card|purchase|spent|charged)\b/i.test(text) ? [/(?:^|\n)\s*at\s+([^\r\n/;,]+)/i] : []),
    ];
    for (const pattern of patterns) {
        const match = text.match(pattern);
        if (!match)
            continue;
        const name = match[1].split(/\s+(?:on|via|using|ref(?:erence)?|utr|rrn|avl|available|balance|a\/c|account|for|from|to)\b|\.\s|\.$/i)[0]
            .replace(/\s+/g, ' ').replace(/^(?:vpa|upi id)\s*[:=-]?\s*/i, '').trim();
        if (name.length < 2 || name.length > 60 || !/[a-z]/i.test(name) ||
            /^(?:your|the|an?|a\/c|account|bank|card|upi|neft|imps|rtgs|atm|cash|rs|inr|xxxx|unknown)\b/i.test(name) ||
            /[₹\r\n]|\b(?:balance|debited|credited|transaction|customer|not you)\b/i.test(name))
            continue;
        return name;
    }
    return null;
}
function extractExplicitReference(text) {
    const match = text.match(/\b(?:ref(?:erence)?|utr|rrn|txn|transaction)\s*(?:id|no\.?|number)?\s*[:#=-]?\s+([a-z0-9]{6,30})\b/i) ||
        text.match(/\b(?:ref(?:erence)?|utr|rrn|txn|transaction)\s*(?:id|no\.?|number)?\s*[:#=-]\s*([a-z0-9]{6,30})\b/i);
    return match && /\d/.test(match[1]) ? match[1].toUpperCase() : null;
}
function factualDescription(type, party, method) {
    if (method === 'atm')
        return 'ATM cash withdrawal';
    if (party)
        return type === 'income' ? `Received from ${party}` : `Payment to ${party}`;
    return type === 'income' ? 'Bank credit' : type === 'expense' ? 'Bank debit' : 'Bank transfer';
}
//# sourceMappingURL=transactionFacts.js.map