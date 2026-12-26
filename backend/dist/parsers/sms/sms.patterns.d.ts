/**
 * Modular Financial SMS Bank & Provider Pattern Registry
 * ─────────────────────────────────────────────────────────────────────────
 * Data-driven definitions for Indian banks, UPI apps, credit card issuers,
 * and wallets. Adding a new institution or format requires adding an entry
 * here — no hardcoded bank assumptions scattered across the codebase.
 * ─────────────────────────────────────────────────────────────────────────
 */
import type { PaymentMethod, SmsTransactionKind, TransactionType } from '../../types/transaction.types';
export interface SmsBankDefinition {
    name: string;
    senderCodes: RegExp[];
    bodyKeywords?: RegExp[];
}
export declare const SMS_BANK_REGISTRY: SmsBankDefinition[];
export interface SmsKindRule {
    kind: SmsTransactionKind;
    canonicalType: TransactionType;
    patterns: RegExp[];
    weight: number;
}
export declare const SMS_KIND_RULES: SmsKindRule[];
export declare const SMS_PAYMENT_METHOD_RULES: Array<{
    method: PaymentMethod;
    patterns: RegExp[];
}>;
/**
 * Resolve institution name from sender header or SMS body.
 */
export declare function detectSmsBankName(senderHeader: string, body: string): {
    bankName: string | null;
    fromSenderHeader: boolean;
};
/**
 * Check if sender header follows Indian DLT commercial/transactional format
 * (e.g., 'VM-HDFCBK', 'AD-SBIUPI', 'JK-ICICIB-S') rather than a personal phone number.
 */
export declare function isCommercialSenderHeader(sender: string): boolean;
