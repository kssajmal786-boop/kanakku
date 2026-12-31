"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.BANK_EMAIL_DOMAINS = void 0;
exports.emailAddressFromHeader = emailAddressFromHeader;
exports.isBankEmailAddress = isBankEmailAddress;
exports.isBankTransactionEmail = isBankTransactionEmail;
// Bank domains from the existing bank classifier. Payment apps and card networks
// are deliberately excluded because this import is for bank emails only.
exports.BANK_EMAIL_DOMAINS = [
    'sbi.co.in', 'onlinesbi.com', 'sbipsg.com', 'pnb.co.in', 'pnbindia.in',
    'bankofbaroda.com', 'bankofbaroda.in', 'canarabank.com', 'canarabank.in',
    'unionbankofindia.com', 'unionbankofindia.co.in', 'bankofindia.co.in',
    'bankofmaharashtra.in', 'centralbankofindia.co.in', 'indianbank.in', 'iob.in',
    'ucoin.in', 'hdfcbank.com', 'icicibank.com', 'axisbank.com', 'kotak.com',
    'kotakbank.com', 'indusind.com', 'yesbank.in', 'rblbank.com',
    'federalbank.co.in', 'southindianbank.com', 'karurbank.com', 'cityunionbank.com',
    'dcbbank.com', 'bandhanbank.com', 'aubank.in', 'equitasbank.com',
    'ujjivansfb.in', 'paytmbank.com', 'airtelpaymentsbank.com', 'jiopaymentsbank.com',
    // HDFC's long-standing alert domain, and the RBI bank-only .bank.in namespace.
    'hdfcbank.net', 'bank.in',
];
function emailAddressFromHeader(from) {
    const bracketed = from.match(/<([^<>]+)>\s*$/);
    const address = (bracketed?.[1] ?? from).trim().toLowerCase();
    return /^[\w.+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(address) ? address : '';
}
function isBankEmailAddress(address) {
    const email = emailAddressFromHeader(address);
    if (!email)
        return false;
    const domain = email.split('@')[1];
    return exports.BANK_EMAIL_DOMAINS.some((bank) => domain === bank || domain.endsWith(`.${bank}`));
}
// Require a completed movement and a monetary amount in the message itself.
// A balance or a future payment alone is insufficient to create a transaction.
function isBankTransactionEmail(email) {
    if (!isBankEmailAddress(email.from))
        return false;
    const subject = email.subject.toLowerCase();
    const text = `${subject}\n${email.combinedBody}`.toLowerCase();
    const nonTransactionSubject = /\b(?:statement|offer|offers|reward points|otp|one time password|verification code|login alert|security alert|reminder|payment due|payment scheduled|mandate registered)\b/;
    const incomplete = /\b(?:payment|transaction|txn|transfer|debit|credit|refund)\s+(?:has\s+)?(?:failed|declined|pending|scheduled|initiated|requested|rejected|in progress|due)\b|\b(?:will be|to be|not|never)\s+(?:debited|credited|paid|charged|withdrawn|refunded|sent|received)\b/;
    // Real alerts often carry promotional footers, so promo wording in the body only
    // disqualifies a message that does not name a masked account or card.
    const promo = /\b(?:reward points|apply now|pre-approved|special offer|loan offer)\b/;
    const maskedAccount = /(?:\bx{2,}|\*{2,}|\bending(?:\s+(?:in|with))?\s+)\s*\d{3,}/;
    if (nonTransactionSubject.test(subject) || incomplete.test(text) || promo.test(subject) ||
        (promo.test(text) && !maskedAccount.test(text)))
        return false;
    const movement = /\b(?:debited|credited|withdrawn|spent|paid|deposited|refunded|reversed|sent|received|charged)\b|\b(?:payment|transaction|txn|transfer)\s+(?:was\s+|has been\s+)?(?:successful|completed|processed)\b/;
    const context = /\b(?:account|a\/c|card|upi|neft|imps|rtgs|atm|transaction|txn|payment|transfer|salary|cash)\b/;
    const amount = /(?:₹|\binr\b|\brs\.?)\s*[\d,]+(?:\.\d{1,2})?/;
    // Ignore balance-only lines when looking for the transaction amount.
    const transactionText = text.replace(/\b(?:(?:available|closing|current|remaining|ledger|account)\s+)?balance\s*(?:is|:|of|=)?\s*(?:₹|\binr\b|\brs\.?)\s*[\d,]+(?:\.\d{1,2})?/g, '');
    return movement.test(transactionText) && context.test(transactionText) && amount.test(transactionText);
}
//# sourceMappingURL=bankTransactionEmail.js.map