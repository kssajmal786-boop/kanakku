"use strict";
/**
 * Modular Financial SMS Bank & Provider Pattern Registry
 * ─────────────────────────────────────────────────────────────────────────
 * Data-driven definitions for Indian banks, UPI apps, credit card issuers,
 * and wallets. Adding a new institution or format requires adding an entry
 * here — no hardcoded bank assumptions scattered across the codebase.
 * ─────────────────────────────────────────────────────────────────────────
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.SMS_PAYMENT_METHOD_RULES = exports.SMS_KIND_RULES = exports.SMS_BANK_REGISTRY = void 0;
exports.detectSmsBankName = detectSmsBankName;
exports.isCommercialSenderHeader = isCommercialSenderHeader;
exports.SMS_BANK_REGISTRY = [
    { name: 'HDFC Bank', senderCodes: [/HDFCBK/i, /HDFCCC/i, /HDFCBN/i, /HDFCLN/i], bodyKeywords: [/\bhdfc\s*bank\b/i] },
    { name: 'ICICI Bank', senderCodes: [/ICICIB/i, /ICICIT/i, /ICICIC/i, /ICICIS/i], bodyKeywords: [/\bicici\s*bank\b/i] },
    { name: 'State Bank of India', senderCodes: [/SBIINB/i, /SBIPSG/i, /SBIUPI/i, /SBICRD/i, /SBIBNK/i, /CBSSBI/i, /ATMSBI/i], bodyKeywords: [/\bsbi\b/i, /\bstate bank of india\b/i] },
    { name: 'Axis Bank', senderCodes: [/AXISBK/i, /AXISCC/i, /AXISMB/i], bodyKeywords: [/\baxis\s*bank\b/i] },
    { name: 'Kotak Mahindra Bank', senderCodes: [/KOTAKB/i, /KOTAKM/i, /KMBANK/i], bodyKeywords: [/\bkotak\b/i] },
    { name: 'Punjab National Bank', senderCodes: [/PNBSMS/i, /PNBBNK/i, /PNBCRD/i], bodyKeywords: [/\bpnb\b/i, /\bpunjab national bank\b/i] },
    { name: 'Bank of Baroda', senderCodes: [/BOBSMS/i, /BOBTXN/i, /BARODA/i], bodyKeywords: [/\bbank of baroda\b/i, /\bbob\s*a\/c\b/i] },
    { name: 'Canara Bank', senderCodes: [/CANBNK/i, /CANARA/i], bodyKeywords: [/\bcanara\s*bank\b/i] },
    { name: 'IndusInd Bank', senderCodes: [/INDUSB/i, /INDUSN/i], bodyKeywords: [/\bindusind\b/i] },
    { name: 'Yes Bank', senderCodes: [/YESBNK/i, /YESCRD/i], bodyKeywords: [/\byes\s*bank\b/i] },
    { name: 'Union Bank of India', senderCodes: [/UNIONB/i, /UBOIIN/i], bodyKeywords: [/\bunion\s*bank\b/i] },
    { name: 'Federal Bank', senderCodes: [/FEDBNK/i, /FEDCRD/i], bodyKeywords: [/\bfederal\s*bank\b/i] },
    { name: 'IDFC FIRST Bank', senderCodes: [/IDFCFB/i, /IDFCBK/i], bodyKeywords: [/\bidfc\b/i] },
    { name: 'RBL Bank', senderCodes: [/RBLBNK/i, /RBLCRD/i], bodyKeywords: [/\brbl\s*bank\b/i] },
    { name: 'South Indian Bank', senderCodes: [/SIBSMS/i, /SIBLNK/i], bodyKeywords: [/\bsouth indian bank\b/i] },
    { name: 'Indian Bank', senderCodes: [/INDBNK/i, /INDBK/i], bodyKeywords: [/\bindian\s*bank\b/i] },
    { name: 'Indian Overseas Bank', senderCodes: [/IOBCHN/i, /IOBSMS/i], bodyKeywords: [/\biob\b/i, /\bindian overseas bank\b/i] },
    { name: 'Bank of India', senderCodes: [/BOIIND/i, /BOISMS/i], bodyKeywords: [/\bbank of india\b/i] },
    { name: 'AU Small Finance Bank', senderCodes: [/AUBANK/i, /AUSFBL/i], bodyKeywords: [/\bau\s*bank\b/i] },
    { name: 'PhonePe', senderCodes: [/PHONPE/i, /PHONEP/i], bodyKeywords: [/\bphonepe\b/i] },
    { name: 'Google Pay', senderCodes: [/GPAYIN/i, /GOOGLE/i, /GPAY/i], bodyKeywords: [/\bgoogle\s*pay\b/i, /\bgpay\b/i] },
    { name: 'Paytm', senderCodes: [/PAYTM/i, /PYTM/i, /PTMPBL/i], bodyKeywords: [/\bpaytm\b/i] },
    { name: 'Amazon Pay', senderCodes: [/AMZNP/i, /AMAZON/i], bodyKeywords: [/\bamazon\s*pay\b/i] },
    { name: 'BHIM UPI', senderCodes: [/BHIMUPI/i, /NPCI/i], bodyKeywords: [/\bbhim\s*upi\b/i] },
    { name: 'Mobikwik', senderCodes: [/MBKWIK/i, /MOBIKW/i], bodyKeywords: [/\bmobikwik\b/i] },
    { name: 'CRED', senderCodes: [/CREDCL/i, /CREDIN/i], bodyKeywords: [/\bcred\b/i] },
    { name: 'SBI Card', senderCodes: [/SBICRD/i], bodyKeywords: [/\bsbi\s*card\b/i] },
    { name: 'OneCard', senderCodes: [/ONECAR/i, /ONECRD/i], bodyKeywords: [/\bonecard\b/i] },
];
exports.SMS_KIND_RULES = [
    {
        kind: 'reversal',
        canonicalType: 'income',
        weight: 12,
        patterns: [
            /\breversed\b/i,
            /\breversal\s+(?:of|for|processed|credited)\b/i,
            /\bauto[- ]?revers(?:al|ed)\b/i,
        ],
    },
    {
        kind: 'refund',
        canonicalType: 'income',
        weight: 11,
        patterns: [
            /\brefund(?:ed)?\s+(?:of|for|processed|credited|received|initiated)\b/i,
            /\bamount\s+refunded\b/i,
            /\bcashback\s+credited\b/i,
            /\brefund\s+(?:rs\.?|inr|₹)/i,
        ],
    },
    {
        kind: 'debit',
        canonicalType: 'expense',
        weight: 8,
        patterns: [
            /\bdebited\b/i,
            /\bspent\b/i,
            /\bpaid\b/i,
            /\bsent\b.*?\b(?:via\s+upi|to|from)\b/i,
            /\bwithdrawn\b/i,
            /\bpurchase\b/i,
            /\bcharged\b/i,
            /\bdeducted\b/i,
            /\btxn\s+of\b.*?\bon\b/i,
            /\bused\s+for\b/i,
            /\bdr\.?\s*(?:rs\.?|inr|₹)/i,
        ],
    },
    {
        kind: 'credit',
        canonicalType: 'income',
        weight: 8,
        patterns: [
            /\bcredited\b/i,
            /\breceived\b/i,
            /\bdeposited\b/i,
            /\bsalary\b.*?\bcredited\b/i,
            /\bcr\.?\s*(?:rs\.?|inr|₹)/i,
        ],
    },
];
exports.SMS_PAYMENT_METHOD_RULES = [
    { method: 'atm', patterns: [/\batm\s*(?:cash|withdrawal|wdl|txn|terminal)?\b/i, /\bcash\s+withdrawn\b/i] },
    { method: 'upi', patterns: [/\bupi\b/i, /\bvpa\b/i, /\bphonepe\b/i, /\bgpay\b/i, /\bgoogle\s*pay\b/i, /\bpaytm\s*upi\b/i, /\bbhim\b/i, /@[\w]{2,}/] },
    { method: 'card', patterns: [/\bcredit\s*card\b/i, /\bdebit\s*card\b/i, /\bcard\s*(?:ending|no\.?|xx|xxxx|\*{2,})\b/i, /\bpos\b/i, /\bcc\s*xx/i, /\bdc\s*xx/i] },
    { method: 'netbanking', patterns: [/\bnet\s*banking\b/i, /\binternet\s*banking\b/i] },
    { method: 'bank', patterns: [/\bneft\b/i, /\brtgs\b/i, /\bimps\b/i, /\bbank\s*transfer\b/i, /\bwallet\b/i, /\ba\/c\b/i, /\baccount\b/i] },
];
/**
 * Resolve institution name from sender header or SMS body.
 */
function detectSmsBankName(senderHeader, body) {
    const cleanSender = senderHeader.trim();
    for (const bank of exports.SMS_BANK_REGISTRY) {
        if (bank.senderCodes.some((re) => re.test(cleanSender))) {
            return { bankName: bank.name, fromSenderHeader: true };
        }
    }
    for (const bank of exports.SMS_BANK_REGISTRY) {
        if (bank.bodyKeywords?.some((re) => re.test(body))) {
            return { bankName: bank.name, fromSenderHeader: false };
        }
    }
    return { bankName: null, fromSenderHeader: false };
}
/**
 * Check if sender header follows Indian DLT commercial/transactional format
 * (e.g., 'VM-HDFCBK', 'AD-SBIUPI', 'JK-ICICIB-S') rather than a personal phone number.
 */
function isCommercialSenderHeader(sender) {
    const s = sender.trim();
    if (!s)
        return false;
    // Pure phone numbers (10-13 digits with optional +) are personal chats
    if (/^\+?\d{10,15}$/.test(s.replace(/[\s\-]/g, ''))) {
        return false;
    }
    // Standard Indian DLT header: XX-XXXXXX or XX-XXXXXX-X or alphanumeric brand ID
    if (/^[A-Za-z]{2}-[A-Za-z0-9]{4,8}(?:-[A-Za-z])?$/.test(s)) {
        return true;
    }
    if (/^[A-Za-z][A-Za-z0-9]{3,11}$/.test(s)) {
        return true;
    }
    return false;
}
//# sourceMappingURL=sms.patterns.js.map