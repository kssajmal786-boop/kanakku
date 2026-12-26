/**
 * SMS Sync Service
 * ─────────────────────────────────────────────────────────────────────────
 * Orchestrates:
 *   • Scoped Android device registration & revocation (hashed opaque tokens)
 *   • User-controlled tracking enable/disable & permission state
 *   • Idempotent SMS batch ingestion (SHA-256 hash dedup, zero raw storage)
 *   • Ephemeral AES-256-GCM encrypted relay queue (purged on PWA ACK)
 *   • Parse-failure metadata logging (sender header + reason only)
 * ─────────────────────────────────────────────────────────────────────────
 */
import { type SmsDeviceRecord, type SmsParseFailureRecord } from '../db';
import type { CanonicalTransaction } from '../types/transaction.types';
import type { IncomingSmsMessage, SmsDevicePublic, SmsPermissionStatus, SmsSyncStatusResponse } from '../types/sms.types';
export declare function hashDeviceToken(rawToken: string): string;
export declare function registerSmsDevice(params: {
    userId: string;
    deviceName: string;
    platform?: string;
    appVersion?: string;
    smsPermissionStatus?: SmsPermissionStatus;
}): Promise<{
    device: SmsDevicePublic;
    deviceToken: string;
}>;
export declare function authenticateSmsDeviceToken(rawToken: string): Promise<SmsDeviceRecord | null>;
export declare function listUserSmsDevices(userId: string): Promise<SmsDevicePublic[]>;
export declare function revokeSmsDevice(userId: string, deviceId: string): Promise<boolean>;
export declare function updateSmsSettings(params: {
    userId: string;
    trackingEnabled?: boolean;
    permissionStatus?: SmsPermissionStatus;
    deviceId?: string;
}): Promise<SmsSyncStatusResponse>;
export declare function getSmsStatus(userId: string): Promise<SmsSyncStatusResponse>;
export declare function ingestSmsBatch(params: {
    userId: string;
    deviceId?: string;
    messages: IncomingSmsMessage[];
    useGeminiFallback?: boolean;
}): Promise<{
    accepted: boolean;
    scanned: number;
    alreadyProcessed: number;
    detected: number;
    needsReview: number;
    ignored: number;
    failedTransactions: number;
    parseErrors: number;
    syncedAt: string;
}>;
export declare function getPendingRelayedTransactions(userId: string): Promise<{
    transactions: CanonicalTransaction[];
    reviewTransactions: CanonicalTransaction[];
}>;
export declare function ackRelayedTransactions(params: {
    userId: string;
    transactionIds: string[];
    duplicatesPrevented?: number;
}): Promise<{
    deleted: number;
    duplicatesPreventedTotal: number;
}>;
export declare function getSmsHistory(userId: string): Promise<{
    lastSyncAt: string | null;
    messagesScanned: number;
    transactionsDetected: number;
    duplicatesPrevented: number;
    parseFailuresCount: number;
    devices: SmsDevicePublic[];
    failures: SmsParseFailureRecord[];
}>;
