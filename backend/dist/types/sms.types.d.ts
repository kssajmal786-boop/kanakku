/**
 * SMS Integration Types
 * ─────────────────────────────────────────────────────────────────────────
 * Shared TypeScript contracts for SMS ingestion, filtering, parsing,
 * device registration, ephemeral encrypted relay, and sync reporting.
 *
 * PRIVACY: Raw SMS bodies are processed strictly in memory during /sms/upload
 * and are NEVER persisted to the server DB or logged.
 * ─────────────────────────────────────────────────────────────────────────
 */
import type { CanonicalTransaction, SmsTransactionKind } from './transaction.types';
export type SmsPermissionStatus = 'granted' | 'denied' | 'unknown';
export type SmsFilterClassification = 'transaction' | 'failed_transaction' | 'ignored';
export interface IncomingSmsMessage {
    /** Sender header (e.g. 'VM-HDFCBK', 'AD-ICICIB', 'PHONPE') */
    sender: string;
    /** Message body (processed in memory ONLY — never persisted or logged) */
    body: string;
    /** Message timestamp as ISO 8601 string or epoch ms */
    timestamp: string | number;
    /** Optional device-computed SHA-256 hash */
    clientHash?: string;
}
export interface SmsFilterResult {
    classification: SmsFilterClassification;
    eligible: boolean;
    reason: string;
    isKnownFinancialSender: boolean;
    detectedBankName: string | null;
}
export interface SmsParseResult {
    success: boolean;
    smsHash: string;
    senderHeader: string;
    status: 'parsed' | 'review' | 'ignored' | 'failed_txn' | 'parse_error';
    reason?: string;
    transaction: CanonicalTransaction | null;
    kind?: SmsTransactionKind;
    confidence?: number;
}
export interface SmsBatchParseSummary {
    parsed: CanonicalTransaction[];
    review: CanonicalTransaction[];
    ignoredCount: number;
    failedTxnCount: number;
    parseErrors: Array<{
        smsHash: string;
        senderHeader: string;
        reason: string;
    }>;
    hashesToRecord: Array<{
        smsHash: string;
        status: 'processed' | 'duplicate' | 'skipped' | 'failed' | 'ignored';
        transactionId: string | null;
    }>;
}
export interface SmsDevicePublic {
    id: string;
    deviceName: string;
    platform: string;
    appVersion: string | null;
    smsPermissionStatus: SmsPermissionStatus;
    trackingEnabled: boolean;
    lastSeenAt: string | null;
    createdAt: string;
}
export interface SmsSyncStatusResponse {
    trackingEnabled: boolean;
    permissionStatus: SmsPermissionStatus;
    connectedDevices: SmsDevicePublic[];
    lastSyncAt: string | null;
    messagesScanned: number;
    transactionsDetected: number;
    duplicatesPrevented: number;
    parseFailures: number;
    pendingCount: number;
    pendingReviewCount: number;
}
