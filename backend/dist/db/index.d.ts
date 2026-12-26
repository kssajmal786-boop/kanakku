/**
 * Server Account Database & Connection Architecture
 * ─────────────────────────────────────────────────────────────────────────
 * PRIVACY RULE:
 * This database stores ONLY account and authentication metadata for Kanakku.
 * It NEVER stores financial transactions, bank data, receipts, or chat logs.
 *
 * Supported Engines:
 *   1. PostgreSQL: Used in production or when DATABASE_URL is configured.
 *   2. Relational Store: Built-in local relational SQL storage with atomic
 *      transactions for zero-config offline/local development.
 * ─────────────────────────────────────────────────────────────────────────
 */
export interface UserRecord {
    id: string;
    email: string;
    display_name: string;
    google_id: string | null;
    password_hash: string | null;
    language: string;
    account_status: 'active' | 'disabled' | 'deleted';
    picture?: string | null;
    work_type?: string | null;
    created_at: string;
    updated_at: string;
    last_login_at: string | null;
}
export interface AccountMetrics {
    totalAccounts: number;
    activeAccounts: number;
    disabledAccounts: number;
    createdToday: number;
    createdThisMonth: number;
    lastLoginRecorded: string | null;
}
/**
 * A user's connected Gmail account, independent of how they log into
 * Kanakku itself. One row per Kanakku user (user_id is unique).
 *
 * PRIVACY: only OAuth credentials + connection metadata live here.
 * Refresh/access tokens are ALWAYS encrypted (AES-256-GCM, via
 * utils/crypto.ts) before being written — never stored in plaintext,
 * never logged, never returned to the frontend.
 */
export interface GmailConnectionRecord {
    id: string;
    user_id: string;
    google_account_email: string;
    encrypted_refresh_token: string;
    encrypted_access_token: string | null;
    token_expiry_ms: number | null;
    scope: string;
    connected_at: string;
    updated_at: string;
}
export interface ProcessedMessageRecord {
    id: string;
    user_id: string;
    gmail_message_id: string;
    processed_at: string;
    status: 'processed' | 'skipped' | 'failed';
    transaction_id: string | null;
}
export interface GmailSyncStateRecord {
    user_id: string;
    last_sync_started_at: string | null;
    last_sync_completed_at: string | null;
    last_successful_message_date: string | null;
    history_id: string | null;
    messages_found: number;
    messages_processed: number;
    messages_deferred: number;
    transactions_found: number;
    transactions_inserted: number;
    deferred_message_ids: string;
    status: 'idle' | 'in_progress' | 'completed' | 'partial' | 'quota_exceeded' | 'failed';
    custom_start_date?: string | null;
    custom_end_date?: string | null;
    active_preset?: string | null;
    updated_at: string;
}
export interface SmsDeviceRecord {
    id: string;
    user_id: string;
    device_name: string;
    platform: string;
    app_version: string | null;
    device_token_hash: string;
    sms_permission_status: 'granted' | 'denied' | 'unknown';
    tracking_enabled: boolean;
    last_seen_at: string | null;
    created_at: string;
    revoked_at: string | null;
}
export interface SmsSyncStateRecord {
    user_id: string;
    tracking_enabled: boolean;
    permission_status: 'granted' | 'denied' | 'unknown';
    last_sync_started_at: string | null;
    last_sync_completed_at: string | null;
    messages_scanned: number;
    transactions_detected: number;
    duplicates_prevented: number;
    parse_failures: number;
    pending_review_count: number;
    updated_at: string;
}
export interface SmsProcessedHashRecord {
    id: string;
    user_id: string;
    sms_hash: string;
    status: 'processed' | 'duplicate' | 'skipped' | 'failed' | 'ignored';
    transaction_id: string | null;
    processed_at: string;
}
export interface SmsPendingRelayRecord {
    id: string;
    user_id: string;
    transaction_id: string;
    encrypted_payload: string;
    status: 'pending' | 'review' | 'acked';
    created_at: string;
    acked_at: string | null;
}
export interface SmsParseFailureRecord {
    id: string;
    user_id: string;
    sender_header: string;
    reason: string;
    status: 'open' | 'dismissed';
    occurred_at: string;
}
declare class DatabaseManager {
    private localEngine;
    private pgEngine;
    private usePostgres;
    private initialized;
    init(): Promise<void>;
    isUsingPostgres(): boolean;
    runMigrations(): Promise<{
        applied: string[];
        alreadyUpToDate: boolean;
    }>;
    findUserById(id: string): Promise<UserRecord | null>;
    findUserByEmail(email: string): Promise<UserRecord | null>;
    findUserByGoogleId(googleId: string): Promise<UserRecord | null>;
    createUser(user: Omit<UserRecord, 'created_at' | 'updated_at'> & {
        created_at?: string;
        updated_at?: string;
    }): Promise<UserRecord>;
    updateUser(id: string, updates: Partial<Omit<UserRecord, 'id' | 'created_at'>>): Promise<UserRecord | null>;
    recordLogin(id: string): Promise<UserRecord | null>;
    getAllUsers(): Promise<UserRecord[]>;
    resetDatabase(): Promise<void>;
    getAccountMetrics(): Promise<AccountMetrics>;
    findGmailConnectionByUserId(userId: string): Promise<GmailConnectionRecord | null>;
    /**
     * Create or replace the Gmail connection for a user (one per user —
     * connecting again simply overwrites the previous credentials).
     */
    upsertGmailConnection(params: {
        userId: string;
        googleAccountEmail: string;
        encryptedRefreshToken: string;
        encryptedAccessToken?: string | null;
        tokenExpiryMs?: number | null;
        scope: string;
    }): Promise<GmailConnectionRecord>;
    /**
     * Update just the access token/expiry after a refresh (called from
     * the Gmail service, keeps the refresh token untouched).
     */
    updateGmailAccessToken(userId: string, encryptedAccessToken: string, tokenExpiryMs: number): Promise<void>;
    deleteGmailConnection(userId: string): Promise<boolean>;
    getProcessedMessageIds(userId: string, candidateIds?: string[]): Promise<Set<string>>;
    recordProcessedMessages(records: ProcessedMessageRecord[]): Promise<void>;
    getGmailSyncState(userId: string): Promise<GmailSyncStateRecord | null>;
    upsertGmailSyncState(state: Partial<GmailSyncStateRecord> & {
        user_id: string;
    }): Promise<GmailSyncStateRecord>;
    createSmsDevice(record: SmsDeviceRecord): Promise<SmsDeviceRecord>;
    listSmsDevices(userId: string): Promise<SmsDeviceRecord[]>;
    findSmsDeviceByTokenHash(tokenHash: string): Promise<SmsDeviceRecord | null>;
    updateSmsDevice(userId: string, deviceId: string, updates: Partial<SmsDeviceRecord>): Promise<SmsDeviceRecord | null>;
    getSmsSyncState(userId: string): Promise<SmsSyncStateRecord | null>;
    upsertSmsSyncState(state: Partial<SmsSyncStateRecord> & {
        user_id: string;
    }): Promise<SmsSyncStateRecord>;
    getProcessedSmsHashes(userId: string, candidateHashes?: string[]): Promise<Set<string>>;
    recordProcessedSmsHashes(records: SmsProcessedHashRecord[]): Promise<void>;
    upsertSmsRelayRecords(records: SmsPendingRelayRecord[]): Promise<void>;
    listPendingSmsRelay(userId: string): Promise<SmsPendingRelayRecord[]>;
    deleteAckedSmsRelay(userId: string, transactionIds: string[]): Promise<number>;
    insertSmsParseFailures(records: SmsParseFailureRecord[]): Promise<void>;
    listSmsParseFailures(userId: string): Promise<SmsParseFailureRecord[]>;
    dismissSmsParseFailure(userId: string, failureId: string): Promise<boolean>;
    close(): Promise<void>;
}
export declare const db: DatabaseManager;
export {};
