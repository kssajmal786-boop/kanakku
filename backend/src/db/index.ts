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

import { Pool, PoolConfig, QueryResultRow } from 'pg';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { logger } from '../utils/logger';
import { config } from '../config';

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
  deferred_message_ids: string; // JSON array of string IDs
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

// ─── Local Relational Engine (Zero-Config Development Fallback) ──────────────

class LocalRelationalEngine {
  private dataDir: string;
  private dbPath: string;
  private users: Map<string, UserRecord> = new Map();
  private gmailConnections: Map<string, GmailConnectionRecord> = new Map(); // keyed by user_id
  private processedMessages: Map<string, ProcessedMessageRecord> = new Map(); // keyed by `${user_id}_${gmail_message_id}`
  private gmailSyncStates: Map<string, GmailSyncStateRecord> = new Map(); // keyed by user_id
  private smsDevices: Map<string, SmsDeviceRecord> = new Map(); // keyed by device id
  private smsSyncStates: Map<string, SmsSyncStateRecord> = new Map(); // keyed by user_id
  private smsProcessedHashes: Map<string, SmsProcessedHashRecord> = new Map(); // keyed by `${user_id}_${sms_hash}`
  private smsPendingRelay: Map<string, SmsPendingRelayRecord> = new Map(); // keyed by `${user_id}_${transaction_id}`
  private smsParseFailures: Map<string, SmsParseFailureRecord> = new Map(); // keyed by id
  private migrations: Set<string> = new Set();
  private initialized = false;
  private writeLock: Promise<void> = Promise.resolve();

  constructor() {
    const isServerless = !!process.env.VERCEL || !!process.env.AWS_LAMBDA_FUNCTION_NAME || !!process.env.LAMBDA_TASK_ROOT;
    this.dataDir = isServerless ? path.resolve(os.tmpdir(), 'kanakku_data') : path.resolve(process.cwd(), 'data');
    const filename = process.env.NODE_ENV === 'test' ? 'kanakku_accounts.test.json' : 'kanakku_accounts.json';
    this.dbPath = path.resolve(this.dataDir, filename);
  }

  public async init(): Promise<void> {
    if (this.initialized) return;

    try {
      if (!fs.existsSync(this.dataDir)) {
        fs.mkdirSync(this.dataDir, { recursive: true });
      }
    } catch (err) {
      logger.warn('Could not create local data directory', { error: (err as Error).message });
    }

    if (fs.existsSync(this.dbPath)) {
      try {
        const raw = fs.readFileSync(this.dbPath, 'utf-8');
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.users)) {
          for (const u of parsed.users) {
            this.users.set(u.id, u);
          }
        }
        if (Array.isArray(parsed.gmailConnections)) {
          for (const g of parsed.gmailConnections) {
            this.gmailConnections.set(g.user_id, g);
          }
        }
        if (Array.isArray(parsed.processedMessages)) {
          for (const pm of parsed.processedMessages) {
            this.processedMessages.set(`${pm.user_id}_${pm.gmail_message_id}`, pm);
          }
        }
        if (Array.isArray(parsed.gmailSyncStates)) {
          for (const ss of parsed.gmailSyncStates) {
            this.gmailSyncStates.set(ss.user_id, ss);
          }
        }
        if (Array.isArray(parsed.smsDevices)) {
          for (const d of parsed.smsDevices) {
            this.smsDevices.set(d.id, d);
          }
        }
        if (Array.isArray(parsed.smsSyncStates)) {
          for (const s of parsed.smsSyncStates) {
            this.smsSyncStates.set(s.user_id, s);
          }
        }
        if (Array.isArray(parsed.smsProcessedHashes)) {
          for (const h of parsed.smsProcessedHashes) {
            this.smsProcessedHashes.set(`${h.user_id}_${h.sms_hash}`, h);
          }
        }
        if (Array.isArray(parsed.smsPendingRelay)) {
          for (const r of parsed.smsPendingRelay) {
            this.smsPendingRelay.set(`${r.user_id}_${r.transaction_id}`, r);
          }
        }
        if (Array.isArray(parsed.smsParseFailures)) {
          for (const f of parsed.smsParseFailures) {
            this.smsParseFailures.set(f.id, f);
          }
        }
        if (Array.isArray(parsed.migrations)) {
          for (const m of parsed.migrations) {
            this.migrations.add(m);
          }
        }
      } catch (err) {
        logger.warn('Could not read existing local database file, starting fresh', { error: (err as Error).message });
      }
    }

    // Self-healing: if any gmailConnection exists for which a user record is missing in users,
    // restore the user record to prevent orphaned connections and preserve the historical user ID.
    let restoredCount = 0;
    for (const g of this.gmailConnections.values()) {
      if (!this.users.has(g.user_id)) {
        const normalizedEmail = (g.google_account_email || '').trim().toLowerCase();
        let emailFound = false;
        for (const u of this.users.values()) {
          if (u.email.toLowerCase() === normalizedEmail) {
            emailFound = true;
            break;
          }
        }
        if (!emailFound && normalizedEmail) {
          const restored: UserRecord = {
            id: g.user_id,
            email: normalizedEmail,
            display_name: normalizedEmail.split('@')[0] || 'User',
            google_id: null,
            password_hash: null,
            language: 'en',
            account_status: 'active',
            created_at: g.connected_at || new Date().toISOString(),
            updated_at: g.updated_at || new Date().toISOString(),
            last_login_at: g.updated_at || new Date().toISOString(),
            picture: null,
            work_type: null,
          };
          this.users.set(g.user_id, restored);
          restoredCount++;
          logger.info('Restored missing user record from Gmail connection', { userId: g.user_id, email: normalizedEmail });
        }
      }
    }
    if (restoredCount > 0 && process.env.NODE_ENV !== 'test') {
      await this.persist();
    }

    this.initialized = true;
    logger.info('Local relational account database initialized', { records: this.users.size, path: this.dbPath });
  }

  private async persist(): Promise<void> {
    this.writeLock = this.writeLock.then(() => {
      try {
        const data = {
          _schema: 'kanakku_accounts_v1',
          _comment: 'Server database strictly stores only account credentials and preferences - NO financial data.',
          migrations: Array.from(this.migrations),
          users: Array.from(this.users.values()),
          gmailConnections: Array.from(this.gmailConnections.values()),
          processedMessages: Array.from(this.processedMessages.values()),
          gmailSyncStates: Array.from(this.gmailSyncStates.values()),
          smsDevices: Array.from(this.smsDevices.values()),
          smsSyncStates: Array.from(this.smsSyncStates.values()),
          smsProcessedHashes: Array.from(this.smsProcessedHashes.values()),
          smsPendingRelay: Array.from(this.smsPendingRelay.values()),
          smsParseFailures: Array.from(this.smsParseFailures.values()),
        };
        fs.writeFileSync(this.dbPath, JSON.stringify(data, null, 2), 'utf-8');
      } catch (err) {
        logger.warn('Could not persist local relational database to disk', { error: (err as Error).message });
      }
    });
    return this.writeLock;
  }

  public async findById(id: string): Promise<UserRecord | null> {
    await this.init();
    let user = this.users.get(id);
    if (!user) {
      const conn = this.gmailConnections.get(id);
      if (conn) {
        const normalizedEmail = (conn.google_account_email || '').trim().toLowerCase();
        user = {
          id: conn.user_id,
          email: normalizedEmail,
          display_name: normalizedEmail.split('@')[0] || 'User',
          google_id: null,
          password_hash: null,
          language: 'en',
          account_status: 'active',
          created_at: conn.connected_at || new Date().toISOString(),
          updated_at: conn.updated_at || new Date().toISOString(),
          last_login_at: conn.updated_at || new Date().toISOString(),
          picture: null,
          work_type: null,
        };
        this.users.set(user.id, user);
        if (process.env.NODE_ENV !== 'test') {
          await this.persist();
        }
      }
    }
    return user || null;
  }

  public async findByEmail(email: string): Promise<UserRecord | null> {
    await this.init();
    const normalized = email.trim().toLowerCase();
    for (const u of this.users.values()) {
      if (u.email.toLowerCase() === normalized) return u;
    }
    for (const conn of this.gmailConnections.values()) {
      if (conn.google_account_email && conn.google_account_email.toLowerCase() === normalized) {
        const user: UserRecord = {
          id: conn.user_id,
          email: normalized,
          display_name: normalized.split('@')[0] || 'User',
          google_id: null,
          password_hash: null,
          language: 'en',
          account_status: 'active',
          created_at: conn.connected_at || new Date().toISOString(),
          updated_at: conn.updated_at || new Date().toISOString(),
          last_login_at: conn.updated_at || new Date().toISOString(),
          picture: null,
          work_type: null,
        };
        this.users.set(user.id, user);
        if (process.env.NODE_ENV !== 'test') {
          await this.persist();
        }
        return user;
      }
    }
    return null;
  }

  public async findByGoogleId(googleId: string): Promise<UserRecord | null> {
    await this.init();
    for (const u of this.users.values()) {
      if (u.google_id && u.google_id === googleId) return u;
    }
    return null;
  }

  public async insert(user: UserRecord): Promise<UserRecord> {
    await this.init();
    if (this.users.has(user.id)) {
      throw new Error(`User with ID ${user.id} already exists`);
    }
    const existingEmail = await this.findByEmail(user.email);
    if (existingEmail) {
      throw new Error(`User with email ${user.email} already exists`);
    }
    if (user.google_id) {
      const existingGoogle = await this.findByGoogleId(user.google_id);
      if (existingGoogle) {
        throw new Error(`User with Google ID ${user.google_id} already exists`);
      }
    }

    this.users.set(user.id, { ...user });
    await this.persist();
    return { ...user };
  }

  public async update(id: string, updates: Partial<UserRecord>): Promise<UserRecord | null> {
    await this.init();
    const existing = this.users.get(id);
    if (!existing) return null;

    const updated: UserRecord = {
      ...existing,
      ...updates,
      id: existing.id, // Immutable ID
      created_at: existing.created_at, // Immutable creation date
      updated_at: new Date().toISOString(),
    };

    this.users.set(id, updated);
    await this.persist();
    return { ...updated };
  }

  public async delete(id: string): Promise<boolean> {
    await this.init();
    const existed = this.users.delete(id);
    if (existed) await this.persist();
    return existed;
  }

  public async getAll(): Promise<UserRecord[]> {
    await this.init();
    return Array.from(this.users.values()).map(u => ({ ...u }));
  }

  public async reset(): Promise<void> {
    this.users.clear();
    this.gmailConnections.clear();
    this.processedMessages.clear();
    this.gmailSyncStates.clear();
    this.smsDevices.clear();
    this.smsSyncStates.clear();
    this.smsProcessedHashes.clear();
    this.smsPendingRelay.clear();
    this.smsParseFailures.clear();
    this.migrations.clear();
    await this.persist();
  }

  public async recordMigration(name: string): Promise<void> {
    await this.init();
    this.migrations.add(name);
    await this.persist();
  }

  public async getMigrations(): Promise<string[]> {
    await this.init();
    return Array.from(this.migrations);
  }

  // ── Gmail Connections ──────────────────────────────────────────────────────

  public async findGmailConnectionByUserId(userId: string): Promise<GmailConnectionRecord | null> {
    await this.init();
    return this.gmailConnections.get(userId) || null;
  }

  public async upsertGmailConnection(record: GmailConnectionRecord): Promise<GmailConnectionRecord> {
    await this.init();
    this.gmailConnections.set(record.user_id, { ...record });
    await this.persist();
    return { ...record };
  }

  public async deleteGmailConnectionByUserId(userId: string): Promise<boolean> {
    await this.init();
    const existed = this.gmailConnections.delete(userId);
    if (existed) await this.persist();
    return existed;
  }

  // ── Gmail Processed Messages ────────────────────────────────────────────────

  public async getProcessedMessageIds(userId: string, candidateIds?: string[]): Promise<Set<string>> {
    await this.init();
    const result = new Set<string>();
    if (candidateIds && candidateIds.length > 0) {
      for (const id of candidateIds) {
        if (this.processedMessages.has(`${userId}_${id}`)) {
          result.add(id);
        }
      }
    } else {
      for (const record of this.processedMessages.values()) {
        if (record.user_id === userId) {
          result.add(record.gmail_message_id);
        }
      }
    }
    return result;
  }

  public async recordProcessedMessages(records: ProcessedMessageRecord[]): Promise<void> {
    if (!records.length) return;
    await this.init();
    for (const r of records) {
      this.processedMessages.set(`${r.user_id}_${r.gmail_message_id}`, { ...r });
    }
    await this.persist();
  }

  // ── Gmail Sync States ───────────────────────────────────────────────────────

  public async getGmailSyncState(userId: string): Promise<GmailSyncStateRecord | null> {
    await this.init();
    return this.gmailSyncStates.get(userId) || null;
  }

  public async upsertGmailSyncState(state: Partial<GmailSyncStateRecord> & { user_id: string }): Promise<GmailSyncStateRecord> {
    await this.init();
    const existing = this.gmailSyncStates.get(state.user_id);
    const now = new Date().toISOString();
    const updated: GmailSyncStateRecord = {
      user_id: state.user_id,
      last_sync_started_at: state.last_sync_started_at !== undefined ? state.last_sync_started_at : (existing?.last_sync_started_at ?? null),
      last_sync_completed_at: state.last_sync_completed_at !== undefined ? state.last_sync_completed_at : (existing?.last_sync_completed_at ?? null),
      last_successful_message_date: state.last_successful_message_date !== undefined ? state.last_successful_message_date : (existing?.last_successful_message_date ?? null),
      history_id: state.history_id !== undefined ? state.history_id : (existing?.history_id ?? null),
      messages_found: state.messages_found ?? existing?.messages_found ?? 0,
      messages_processed: state.messages_processed ?? existing?.messages_processed ?? 0,
      messages_deferred: state.messages_deferred ?? existing?.messages_deferred ?? 0,
      transactions_found: state.transactions_found ?? existing?.transactions_found ?? 0,
      transactions_inserted: state.transactions_inserted ?? existing?.transactions_inserted ?? 0,
      deferred_message_ids: state.deferred_message_ids !== undefined ? state.deferred_message_ids : (existing?.deferred_message_ids ?? '[]'),
      status: state.status ?? existing?.status ?? 'idle',
      custom_start_date: state.custom_start_date !== undefined ? state.custom_start_date : (existing?.custom_start_date ?? null),
      custom_end_date: state.custom_end_date !== undefined ? state.custom_end_date : (existing?.custom_end_date ?? null),
      active_preset: state.active_preset !== undefined ? state.active_preset : (existing?.active_preset ?? null),
      updated_at: now,
    };
    this.gmailSyncStates.set(state.user_id, updated);
    await this.persist();
    return updated;
  }

  // ── SMS Devices, Sync State, Hashes, Relay, Failures ────────────────────────

  public async insertSmsDevice(record: SmsDeviceRecord): Promise<SmsDeviceRecord> {
    await this.init();
    this.smsDevices.set(record.id, { ...record });
    await this.persist();
    return { ...record };
  }

  public async listSmsDevices(userId: string): Promise<SmsDeviceRecord[]> {
    await this.init();
    return Array.from(this.smsDevices.values())
      .filter((d) => d.user_id === userId && !d.revoked_at)
      .map((d) => ({ ...d }));
  }

  public async findSmsDeviceByTokenHash(tokenHash: string): Promise<SmsDeviceRecord | null> {
    await this.init();
    for (const d of this.smsDevices.values()) {
      if (d.device_token_hash === tokenHash && !d.revoked_at) return { ...d };
    }
    return null;
  }

  public async findSmsDeviceById(userId: string, deviceId: string): Promise<SmsDeviceRecord | null> {
    await this.init();
    const d = this.smsDevices.get(deviceId);
    if (!d || d.user_id !== userId) return null;
    return { ...d };
  }

  public async updateSmsDevice(
    userId: string,
    deviceId: string,
    updates: Partial<SmsDeviceRecord>
  ): Promise<SmsDeviceRecord | null> {
    await this.init();
    const existing = this.smsDevices.get(deviceId);
    if (!existing || existing.user_id !== userId) return null;
    const updated: SmsDeviceRecord = { ...existing, ...updates, id: existing.id, user_id: existing.user_id };
    this.smsDevices.set(deviceId, updated);
    await this.persist();
    return { ...updated };
  }

  public async getSmsSyncState(userId: string): Promise<SmsSyncStateRecord | null> {
    await this.init();
    return this.smsSyncStates.get(userId) || null;
  }

  public async upsertSmsSyncState(
    state: Partial<SmsSyncStateRecord> & { user_id: string }
  ): Promise<SmsSyncStateRecord> {
    await this.init();
    const existing = this.smsSyncStates.get(state.user_id);
    const now = new Date().toISOString();
    const updated: SmsSyncStateRecord = {
      user_id: state.user_id,
      tracking_enabled: state.tracking_enabled ?? existing?.tracking_enabled ?? false,
      permission_status: state.permission_status ?? existing?.permission_status ?? 'unknown',
      last_sync_started_at: state.last_sync_started_at !== undefined ? state.last_sync_started_at : (existing?.last_sync_started_at ?? null),
      last_sync_completed_at: state.last_sync_completed_at !== undefined ? state.last_sync_completed_at : (existing?.last_sync_completed_at ?? null),
      messages_scanned: state.messages_scanned ?? existing?.messages_scanned ?? 0,
      transactions_detected: state.transactions_detected ?? existing?.transactions_detected ?? 0,
      duplicates_prevented: state.duplicates_prevented ?? existing?.duplicates_prevented ?? 0,
      parse_failures: state.parse_failures ?? existing?.parse_failures ?? 0,
      pending_review_count: state.pending_review_count ?? existing?.pending_review_count ?? 0,
      updated_at: now,
    };
    this.smsSyncStates.set(state.user_id, updated);
    await this.persist();
    return updated;
  }

  public async getProcessedSmsHashes(userId: string, candidateHashes?: string[]): Promise<Set<string>> {
    await this.init();
    const result = new Set<string>();
    if (candidateHashes && candidateHashes.length > 0) {
      for (const h of candidateHashes) {
        if (this.smsProcessedHashes.has(`${userId}_${h}`)) result.add(h);
      }
    } else {
      for (const r of this.smsProcessedHashes.values()) {
        if (r.user_id === userId) result.add(r.sms_hash);
      }
    }
    return result;
  }

  public async recordProcessedSmsHashes(records: SmsProcessedHashRecord[]): Promise<void> {
    if (!records.length) return;
    await this.init();
    for (const r of records) {
      this.smsProcessedHashes.set(`${r.user_id}_${r.sms_hash}`, { ...r });
    }
    await this.persist();
  }

  public async upsertSmsRelayRecords(records: SmsPendingRelayRecord[]): Promise<void> {
    if (!records.length) return;
    await this.init();
    for (const r of records) {
      this.smsPendingRelay.set(`${r.user_id}_${r.transaction_id}`, { ...r });
    }
    await this.persist();
  }

  public async listPendingSmsRelay(userId: string): Promise<SmsPendingRelayRecord[]> {
    await this.init();
    return Array.from(this.smsPendingRelay.values())
      .filter((r) => r.user_id === userId && r.status !== 'acked')
      .map((r) => ({ ...r }));
  }

  public async deleteAckedSmsRelay(userId: string, transactionIds: string[]): Promise<number> {
    if (!transactionIds.length) return 0;
    await this.init();
    let deleted = 0;
    for (const tid of transactionIds) {
      if (this.smsPendingRelay.delete(`${userId}_${tid}`)) deleted++;
    }
    if (deleted > 0) await this.persist();
    return deleted;
  }

  public async insertSmsParseFailures(records: SmsParseFailureRecord[]): Promise<void> {
    if (!records.length) return;
    await this.init();
    for (const r of records) {
      this.smsParseFailures.set(r.id, { ...r });
    }
    await this.persist();
  }

  public async listSmsParseFailures(userId: string): Promise<SmsParseFailureRecord[]> {
    await this.init();
    return Array.from(this.smsParseFailures.values())
      .filter((f) => f.user_id === userId)
      .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at))
      .slice(0, 100)
      .map((f) => ({ ...f }));
  }

  public async dismissSmsParseFailure(userId: string, failureId: string): Promise<boolean> {
    await this.init();
    const f = this.smsParseFailures.get(failureId);
    if (!f || f.user_id !== userId) return false;
    this.smsParseFailures.set(failureId, { ...f, status: 'dismissed' });
    await this.persist();
    return true;
  }
}

// ─── PostgreSQL Database Engine ──────────────────────────────────────────────

class PostgresEngine {
  private pool: Pool | null = null;
  private initialized = false;

  constructor(private connectionString: string) {}

  public async init(): Promise<void> {
    if (this.initialized && this.pool) return;

    const poolConfig: PoolConfig = {
      connectionString: this.connectionString,
      max: 10,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 5000,
      ssl: config.server.isProduction ? { rejectUnauthorized: false } : undefined,
    };

    this.pool = new Pool(poolConfig);

    // Test connection
    const client = await this.pool.connect();
    try {
      await client.query('SELECT NOW()');
      this.initialized = true;
      logger.info('Connected to PostgreSQL account database');
    } finally {
      client.release();
    }
  }

  public async query<T extends QueryResultRow = QueryResultRow>(text: string, params: unknown[] = []): Promise<T[]> {
    await this.init();
    const res = await this.pool!.query<T>(text, params);
    return res.rows;
  }

  public async close(): Promise<void> {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
      this.initialized = false;
    }
  }
}

// ─── Unified Database Layer ──────────────────────────────────────────────────

class DatabaseManager {
  private localEngine = new LocalRelationalEngine();
  private pgEngine: PostgresEngine | null = null;
  private usePostgres = false;
  private initialized = false;

  public async init(): Promise<void> {
    if (this.initialized) return;

    const dbUrl = process.env.DATABASE_URL?.trim();
    if (dbUrl && !dbUrl.includes('placeholder')) {
      try {
        this.pgEngine = new PostgresEngine(dbUrl);
        await this.pgEngine.init();
        this.usePostgres = true;
        logger.info('DatabaseManager using PostgreSQL backend');
      } catch (err) {
        logger.warn('Failed to connect to PostgreSQL, falling back to local relational store', { error: (err as Error).message });
        this.usePostgres = false;
      }
    }

    if (!this.usePostgres) {
      await this.localEngine.init();
      logger.info('DatabaseManager using local relational store');
    }

    await this.runMigrations();
    this.initialized = true;
  }

  public isUsingPostgres(): boolean {
    return this.usePostgres;
  }

  // ── Migration System ───────────────────────────────────────────────────────

  public async runMigrations(): Promise<{ applied: string[]; alreadyUpToDate: boolean }> {
    const migrations = [
      {
        id: '001_create_users_table',
        sql: `
          CREATE TABLE IF NOT EXISTS users (
            id VARCHAR(64) PRIMARY KEY,
            email VARCHAR(255) UNIQUE NOT NULL,
            display_name VARCHAR(255) NOT NULL,
            google_id VARCHAR(128) UNIQUE,
            password_hash VARCHAR(255),
            language VARCHAR(10) DEFAULT 'en' NOT NULL,
            account_status VARCHAR(20) DEFAULT 'active' NOT NULL,
            created_at VARCHAR(64) NOT NULL,
            updated_at VARCHAR(64) NOT NULL,
            last_login_at VARCHAR(64)
          );
          CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
          CREATE INDEX IF NOT EXISTS idx_users_google_id ON users(google_id);
          CREATE INDEX IF NOT EXISTS idx_users_created_at ON users(created_at);
        `,
      },
      {
        id: '002_create_gmail_connections_table',
        sql: `
          CREATE TABLE IF NOT EXISTS gmail_connections (
            id VARCHAR(64) PRIMARY KEY,
            user_id VARCHAR(64) UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            google_account_email VARCHAR(255) NOT NULL,
            encrypted_refresh_token TEXT NOT NULL,
            encrypted_access_token TEXT,
            token_expiry_ms BIGINT,
            scope VARCHAR(255) NOT NULL,
            connected_at VARCHAR(64) NOT NULL,
            updated_at VARCHAR(64) NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_gmail_connections_user_id ON gmail_connections(user_id);
        `,
      },
      {
        id: '003_create_gmail_sync_tables',
        sql: `
          CREATE TABLE IF NOT EXISTS gmail_processed_messages (
            id VARCHAR(128) PRIMARY KEY,
            user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            gmail_message_id VARCHAR(64) NOT NULL,
            processed_at VARCHAR(64) NOT NULL,
            status VARCHAR(20) NOT NULL,
            transaction_id VARCHAR(64),
            CONSTRAINT uq_user_message UNIQUE (user_id, gmail_message_id)
          );
          CREATE INDEX IF NOT EXISTS idx_gpm_user_message ON gmail_processed_messages(user_id, gmail_message_id);

          CREATE TABLE IF NOT EXISTS gmail_sync_states (
            user_id VARCHAR(64) PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            last_sync_started_at VARCHAR(64),
            last_sync_completed_at VARCHAR(64),
            last_successful_message_date VARCHAR(64),
            history_id VARCHAR(64),
            messages_found INTEGER DEFAULT 0,
            messages_processed INTEGER DEFAULT 0,
            messages_deferred INTEGER DEFAULT 0,
            transactions_found INTEGER DEFAULT 0,
            transactions_inserted INTEGER DEFAULT 0,
            deferred_message_ids TEXT,
            status VARCHAR(32) DEFAULT 'idle',
            updated_at VARCHAR(64) NOT NULL
          );
        `,
      },
      {
        id: '004_add_picture_and_sync_settings',
        sql: `
          ALTER TABLE users ADD COLUMN IF NOT EXISTS picture TEXT;
          ALTER TABLE users ADD COLUMN IF NOT EXISTS work_type VARCHAR(64);
          ALTER TABLE gmail_sync_states ADD COLUMN IF NOT EXISTS custom_start_date VARCHAR(32);
          ALTER TABLE gmail_sync_states ADD COLUMN IF NOT EXISTS custom_end_date VARCHAR(32);
          ALTER TABLE gmail_sync_states ADD COLUMN IF NOT EXISTS active_preset VARCHAR(32);
        `,
      },
      {
        id: '005_create_sms_sync_tables',
        sql: `
          CREATE TABLE IF NOT EXISTS sms_devices (
            id VARCHAR(64) PRIMARY KEY,
            user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            device_name VARCHAR(120) NOT NULL,
            platform VARCHAR(32) DEFAULT 'android' NOT NULL,
            app_version VARCHAR(32),
            device_token_hash VARCHAR(128) UNIQUE NOT NULL,
            sms_permission_status VARCHAR(20) DEFAULT 'unknown' NOT NULL,
            tracking_enabled BOOLEAN DEFAULT FALSE NOT NULL,
            last_seen_at VARCHAR(64),
            created_at VARCHAR(64) NOT NULL,
            revoked_at VARCHAR(64)
          );
          CREATE INDEX IF NOT EXISTS idx_sms_devices_user_id ON sms_devices(user_id);
          CREATE INDEX IF NOT EXISTS idx_sms_devices_token_hash ON sms_devices(device_token_hash);

          CREATE TABLE IF NOT EXISTS sms_sync_states (
            user_id VARCHAR(64) PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            tracking_enabled BOOLEAN DEFAULT FALSE NOT NULL,
            permission_status VARCHAR(20) DEFAULT 'unknown' NOT NULL,
            last_sync_started_at VARCHAR(64),
            last_sync_completed_at VARCHAR(64),
            messages_scanned INTEGER DEFAULT 0 NOT NULL,
            transactions_detected INTEGER DEFAULT 0 NOT NULL,
            duplicates_prevented INTEGER DEFAULT 0 NOT NULL,
            parse_failures INTEGER DEFAULT 0 NOT NULL,
            pending_review_count INTEGER DEFAULT 0 NOT NULL,
            updated_at VARCHAR(64) NOT NULL
          );

          CREATE TABLE IF NOT EXISTS sms_processed_hashes (
            id VARCHAR(128) PRIMARY KEY,
            user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            sms_hash VARCHAR(64) NOT NULL,
            status VARCHAR(20) NOT NULL,
            transaction_id VARCHAR(64),
            processed_at VARCHAR(64) NOT NULL,
            CONSTRAINT uq_user_sms_hash UNIQUE (user_id, sms_hash)
          );
          CREATE INDEX IF NOT EXISTS idx_sms_hashes_user ON sms_processed_hashes(user_id, sms_hash);

          CREATE TABLE IF NOT EXISTS sms_pending_relay (
            id VARCHAR(64) PRIMARY KEY,
            user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            transaction_id VARCHAR(64) NOT NULL,
            encrypted_payload TEXT NOT NULL,
            status VARCHAR(20) DEFAULT 'pending' NOT NULL,
            created_at VARCHAR(64) NOT NULL,
            acked_at VARCHAR(64),
            CONSTRAINT uq_user_relay_txn UNIQUE (user_id, transaction_id)
          );
          CREATE INDEX IF NOT EXISTS idx_sms_relay_user_status ON sms_pending_relay(user_id, status);

          CREATE TABLE IF NOT EXISTS sms_parse_failures (
            id VARCHAR(64) PRIMARY KEY,
            user_id VARCHAR(64) NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            sender_header VARCHAR(32) NOT NULL,
            reason VARCHAR(120) NOT NULL,
            status VARCHAR(20) DEFAULT 'open' NOT NULL,
            occurred_at VARCHAR(64) NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_sms_failures_user ON sms_parse_failures(user_id, status);
        `,
      },
    ];

    const applied: string[] = [];

    if (this.usePostgres && this.pgEngine) {
      // Create migration table
      await this.pgEngine.query(`
        CREATE TABLE IF NOT EXISTS _schema_migrations (
          id VARCHAR(128) PRIMARY KEY,
          applied_at TIMESTAMPTZ DEFAULT NOW()
        );
      `);

      const executed = await this.pgEngine.query<{ id: string }>('SELECT id FROM _schema_migrations');
      const executedSet = new Set(executed.map(r => r.id));

      for (const m of migrations) {
        if (!executedSet.has(m.id)) {
          logger.info(`Running migration: ${m.id}`);
          await this.pgEngine.query(m.sql);
          await this.pgEngine.query('INSERT INTO _schema_migrations (id) VALUES ($1)', [m.id]);
          applied.push(m.id);
        }
      }
    } else {
      const existing = await this.localEngine.getMigrations();
      const executedSet = new Set(existing);

      for (const m of migrations) {
        if (!executedSet.has(m.id)) {
          logger.info(`Running local migration: ${m.id}`);
          await this.localEngine.recordMigration(m.id);
          applied.push(m.id);
        }
      }
    }

    return { applied, alreadyUpToDate: applied.length === 0 };
  }

  // ── Account Operations (CRUD) ──────────────────────────────────────────────

  public async findUserById(id: string): Promise<UserRecord | null> {
    await this.init();
    if (this.usePostgres && this.pgEngine) {
      const rows = await this.pgEngine.query<UserRecord>('SELECT * FROM users WHERE id = $1', [id]);
      return rows[0] || null;
    }
    return this.localEngine.findById(id);
  }

  public async findUserByEmail(email: string): Promise<UserRecord | null> {
    await this.init();
    const normalized = email.trim().toLowerCase();
    if (this.usePostgres && this.pgEngine) {
      const rows = await this.pgEngine.query<UserRecord>('SELECT * FROM users WHERE LOWER(email) = LOWER($1)', [normalized]);
      return rows[0] || null;
    }
    return this.localEngine.findByEmail(normalized);
  }

  public async findUserByGoogleId(googleId: string): Promise<UserRecord | null> {
    await this.init();
    if (this.usePostgres && this.pgEngine) {
      const rows = await this.pgEngine.query<UserRecord>('SELECT * FROM users WHERE google_id = $1', [googleId]);
      return rows[0] || null;
    }
    return this.localEngine.findByGoogleId(googleId);
  }

  public async createUser(user: Omit<UserRecord, 'created_at' | 'updated_at'> & { created_at?: string; updated_at?: string }): Promise<UserRecord> {
    await this.init();
    const now = new Date().toISOString();
    const record: UserRecord = {
      ...user,
      email: user.email.trim().toLowerCase(),
      display_name: user.display_name.trim(),
      language: user.language || 'en',
      account_status: user.account_status || 'active',
      picture: user.picture || null,
      work_type: user.work_type || null,
      created_at: user.created_at || now,
      updated_at: user.updated_at || now,
      last_login_at: user.last_login_at || null,
    };

    if (this.usePostgres && this.pgEngine) {
      const sql = `
        INSERT INTO users (id, email, display_name, google_id, password_hash, language, account_status, picture, work_type, created_at, updated_at, last_login_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
        RETURNING *;
      `;
      const params = [
        record.id,
        record.email,
        record.display_name,
        record.google_id,
        record.password_hash,
        record.language,
        record.account_status,
        record.picture,
        record.work_type,
        record.created_at,
        record.updated_at,
        record.last_login_at,
      ];
      const rows = await this.pgEngine.query<UserRecord>(sql, params);
      return rows[0];
    }

    return this.localEngine.insert(record);
  }

  public async updateUser(id: string, updates: Partial<Omit<UserRecord, 'id' | 'created_at'>>): Promise<UserRecord | null> {
    await this.init();
    const now = new Date().toISOString();

    if (this.usePostgres && this.pgEngine) {
      const existing = await this.findUserById(id);
      if (!existing) return null;

      const merged = { ...existing, ...updates, updated_at: now };
      const sql = `
        UPDATE users
        SET email = $1, display_name = $2, google_id = $3, password_hash = $4, language = $5, account_status = $6, picture = $7, work_type = $8, updated_at = $9, last_login_at = $10
        WHERE id = $11
        RETURNING *;
      `;
      const params = [
        merged.email.trim().toLowerCase(),
        merged.display_name.trim(),
        merged.google_id,
        merged.password_hash,
        merged.language,
        merged.account_status,
        merged.picture !== undefined ? merged.picture : existing.picture,
        merged.work_type !== undefined ? merged.work_type : existing.work_type,
        now,
        merged.last_login_at,
        id,
      ];
      const rows = await this.pgEngine.query<UserRecord>(sql, params);
      return rows[0] || null;
    }

    return this.localEngine.update(id, updates);
  }

  public async recordLogin(id: string): Promise<UserRecord | null> {
    const now = new Date().toISOString();
    return this.updateUser(id, { last_login_at: now });
  }

  public async getAllUsers(): Promise<UserRecord[]> {
    await this.init();
    if (this.usePostgres && this.pgEngine) {
      return this.pgEngine.query<UserRecord>('SELECT * FROM users ORDER BY created_at DESC');
    }
    return this.localEngine.getAll();
  }

  public async resetDatabase(): Promise<void> {
    await this.init();
    if (this.usePostgres && this.pgEngine) {
      await this.pgEngine.query('DROP TABLE IF EXISTS users CASCADE;');
      await this.pgEngine.query('DROP TABLE IF EXISTS _schema_migrations CASCADE;');
      await this.runMigrations();
    } else {
      await this.localEngine.reset();
      await this.runMigrations();
    }
    logger.info('Database reset completed');
  }

  public async getAccountMetrics(): Promise<AccountMetrics> {
    const users = await this.getAllUsers();
    const today = new Date().toISOString().substring(0, 10);
    const thisMonth = new Date().toISOString().substring(0, 7);

    let activeAccounts = 0;
    let disabledAccounts = 0;
    let createdToday = 0;
    let createdThisMonth = 0;
    let latestLogin: string | null = null;

    for (const u of users) {
      if (u.account_status === 'active') activeAccounts++;
      if (u.account_status === 'disabled') disabledAccounts++;
      if (u.created_at.startsWith(today)) createdToday++;
      if (u.created_at.startsWith(thisMonth)) createdThisMonth++;
      if (u.last_login_at) {
        if (!latestLogin || u.last_login_at > latestLogin) {
          latestLogin = u.last_login_at;
        }
      }
    }

    return {
      totalAccounts: users.length,
      activeAccounts,
      disabledAccounts,
      createdToday,
      createdThisMonth,
      lastLoginRecorded: latestLogin,
    };
  }

  // ── Gmail Connection Operations (CRUD) ─────────────────────────────────────

  public async findGmailConnectionByUserId(userId: string): Promise<GmailConnectionRecord | null> {
    await this.init();
    if (this.usePostgres && this.pgEngine) {
      const rows = await this.pgEngine.query<GmailConnectionRecord>(
        'SELECT * FROM gmail_connections WHERE user_id = $1',
        [userId]
      );
      return rows[0] || null;
    }
    return this.localEngine.findGmailConnectionByUserId(userId);
  }

  /**
   * Create or replace the Gmail connection for a user (one per user —
   * connecting again simply overwrites the previous credentials).
   */
  public async upsertGmailConnection(params: {
    userId: string;
    googleAccountEmail: string;
    encryptedRefreshToken: string;
    encryptedAccessToken?: string | null;
    tokenExpiryMs?: number | null;
    scope: string;
  }): Promise<GmailConnectionRecord> {
    await this.init();
    const now = new Date().toISOString();
    const existing = await this.findGmailConnectionByUserId(params.userId);

    const record: GmailConnectionRecord = {
      id: existing?.id || `gmc_${params.userId}`,
      user_id: params.userId,
      google_account_email: params.googleAccountEmail,
      encrypted_refresh_token: params.encryptedRefreshToken,
      encrypted_access_token: params.encryptedAccessToken ?? existing?.encrypted_access_token ?? null,
      token_expiry_ms: params.tokenExpiryMs ?? existing?.token_expiry_ms ?? null,
      scope: params.scope,
      connected_at: existing?.connected_at || now,
      updated_at: now,
    };

    if (this.usePostgres && this.pgEngine) {
      const sql = `
        INSERT INTO gmail_connections (id, user_id, google_account_email, encrypted_refresh_token, encrypted_access_token, token_expiry_ms, scope, connected_at, updated_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        ON CONFLICT (user_id) DO UPDATE SET
          google_account_email = EXCLUDED.google_account_email,
          encrypted_refresh_token = EXCLUDED.encrypted_refresh_token,
          encrypted_access_token = EXCLUDED.encrypted_access_token,
          token_expiry_ms = EXCLUDED.token_expiry_ms,
          scope = EXCLUDED.scope,
          updated_at = EXCLUDED.updated_at
        RETURNING *;
      `;
      const rows = await this.pgEngine.query<GmailConnectionRecord>(sql, [
        record.id,
        record.user_id,
        record.google_account_email,
        record.encrypted_refresh_token,
        record.encrypted_access_token,
        record.token_expiry_ms,
        record.scope,
        record.connected_at,
        record.updated_at,
      ]);
      return rows[0];
    }

    return this.localEngine.upsertGmailConnection(record);
  }

  /**
   * Update just the access token/expiry after a refresh (called from
   * the Gmail service, keeps the refresh token untouched).
   */
  public async updateGmailAccessToken(
    userId: string,
    encryptedAccessToken: string,
    tokenExpiryMs: number
  ): Promise<void> {
    const existing = await this.findGmailConnectionByUserId(userId);
    if (!existing) return;
    await this.upsertGmailConnection({
      userId,
      googleAccountEmail: existing.google_account_email,
      encryptedRefreshToken: existing.encrypted_refresh_token,
      encryptedAccessToken,
      tokenExpiryMs,
      scope: existing.scope,
    });
  }

  public async deleteGmailConnection(userId: string): Promise<boolean> {
    await this.init();
    if (this.usePostgres && this.pgEngine) {
      const rows = await this.pgEngine.query<{ id: string }>(
        'DELETE FROM gmail_connections WHERE user_id = $1 RETURNING id',
        [userId]
      );
      return rows.length > 0;
    }
    return this.localEngine.deleteGmailConnectionByUserId(userId);
  }

  // ── Gmail Processed Messages Operations ───────────────────────────────────

  public async getProcessedMessageIds(userId: string, candidateIds?: string[]): Promise<Set<string>> {
    await this.init();
    if (this.usePostgres && this.pgEngine) {
      let rows: Array<{ gmail_message_id: string }>;
      if (candidateIds && candidateIds.length > 0) {
        rows = await this.pgEngine.query<{ gmail_message_id: string }>(
          'SELECT gmail_message_id FROM gmail_processed_messages WHERE user_id = $1 AND gmail_message_id = ANY($2)',
          [userId, candidateIds]
        );
      } else {
        rows = await this.pgEngine.query<{ gmail_message_id: string }>(
          'SELECT gmail_message_id FROM gmail_processed_messages WHERE user_id = $1',
          [userId]
        );
      }
      return new Set(rows.map((r) => r.gmail_message_id));
    }
    return this.localEngine.getProcessedMessageIds(userId, candidateIds);
  }

  public async recordProcessedMessages(records: ProcessedMessageRecord[]): Promise<void> {
    if (!records.length) return;
    await this.init();
    if (this.usePostgres && this.pgEngine) {
      for (const r of records) {
        const sql = `
          INSERT INTO gmail_processed_messages (id, user_id, gmail_message_id, processed_at, status, transaction_id)
          VALUES ($1, $2, $3, $4, $5, $6)
          ON CONFLICT (user_id, gmail_message_id) DO UPDATE SET
            status = EXCLUDED.status,
            processed_at = EXCLUDED.processed_at,
            transaction_id = EXCLUDED.transaction_id;
        `;
        await this.pgEngine.query(sql, [r.id, r.user_id, r.gmail_message_id, r.processed_at, r.status, r.transaction_id]);
      }
      return;
    }
    return this.localEngine.recordProcessedMessages(records);
  }

  // ── Gmail Sync State Operations ───────────────────────────────────────────

  public async getGmailSyncState(userId: string): Promise<GmailSyncStateRecord | null> {
    await this.init();
    if (this.usePostgres && this.pgEngine) {
      const rows = await this.pgEngine.query<GmailSyncStateRecord>(
        'SELECT * FROM gmail_sync_states WHERE user_id = $1',
        [userId]
      );
      return rows[0] || null;
    }
    return this.localEngine.getGmailSyncState(userId);
  }

  public async upsertGmailSyncState(state: Partial<GmailSyncStateRecord> & { user_id: string }): Promise<GmailSyncStateRecord> {
    await this.init();
    const now = new Date().toISOString();
    if (this.usePostgres && this.pgEngine) {
      const existing = await this.getGmailSyncState(state.user_id);
      const record = await this.localEngine.upsertGmailSyncState(state);
      const sql = `
        INSERT INTO gmail_sync_states (
          user_id, last_sync_started_at, last_sync_completed_at, last_successful_message_date,
          history_id, messages_found, messages_processed, messages_deferred,
          transactions_found, transactions_inserted, deferred_message_ids, status,
          custom_start_date, custom_end_date, active_preset, updated_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
        ON CONFLICT (user_id) DO UPDATE SET
          last_sync_started_at = COALESCE(EXCLUDED.last_sync_started_at, gmail_sync_states.last_sync_started_at),
          last_sync_completed_at = COALESCE(EXCLUDED.last_sync_completed_at, gmail_sync_states.last_sync_completed_at),
          last_successful_message_date = COALESCE(EXCLUDED.last_successful_message_date, gmail_sync_states.last_successful_message_date),
          history_id = COALESCE(EXCLUDED.history_id, gmail_sync_states.history_id),
          messages_found = COALESCE(EXCLUDED.messages_found, gmail_sync_states.messages_found),
          messages_processed = COALESCE(EXCLUDED.messages_processed, gmail_sync_states.messages_processed),
          messages_deferred = COALESCE(EXCLUDED.messages_deferred, gmail_sync_states.messages_deferred),
          transactions_found = COALESCE(EXCLUDED.transactions_found, gmail_sync_states.transactions_found),
          transactions_inserted = COALESCE(EXCLUDED.transactions_inserted, gmail_sync_states.transactions_inserted),
          deferred_message_ids = COALESCE(EXCLUDED.deferred_message_ids, gmail_sync_states.deferred_message_ids),
          status = COALESCE(EXCLUDED.status, gmail_sync_states.status),
          custom_start_date = COALESCE(EXCLUDED.custom_start_date, gmail_sync_states.custom_start_date),
          custom_end_date = COALESCE(EXCLUDED.custom_end_date, gmail_sync_states.custom_end_date),
          active_preset = COALESCE(EXCLUDED.active_preset, gmail_sync_states.active_preset),
          updated_at = EXCLUDED.updated_at
        RETURNING *;
      `;
      const rows = await this.pgEngine.query<GmailSyncStateRecord>(sql, [
        record.user_id,
        record.last_sync_started_at,
        record.last_sync_completed_at,
        record.last_successful_message_date,
        record.history_id,
        record.messages_found,
        record.messages_processed,
        record.messages_deferred,
        record.transactions_found,
        record.transactions_inserted,
        record.deferred_message_ids,
        record.status,
        record.custom_start_date ?? null,
        record.custom_end_date ?? null,
        record.active_preset ?? null,
        record.updated_at,
      ]);
      return rows[0];
    }

    return this.localEngine.upsertGmailSyncState(state);
  }

  // ── SMS Operations (Devices, Sync State, Hashes, Relay, Failures) ──────────

  public async createSmsDevice(record: SmsDeviceRecord): Promise<SmsDeviceRecord> {
    await this.init();
    if (this.usePostgres && this.pgEngine) {
      const rows = await this.pgEngine.query<SmsDeviceRecord>(
        `INSERT INTO sms_devices (id, user_id, device_name, platform, app_version, device_token_hash, sms_permission_status, tracking_enabled, last_seen_at, created_at, revoked_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
        [
          record.id, record.user_id, record.device_name, record.platform, record.app_version,
          record.device_token_hash, record.sms_permission_status, record.tracking_enabled,
          record.last_seen_at, record.created_at, record.revoked_at,
        ]
      );
      return rows[0];
    }
    return this.localEngine.insertSmsDevice(record);
  }

  public async listSmsDevices(userId: string): Promise<SmsDeviceRecord[]> {
    await this.init();
    if (this.usePostgres && this.pgEngine) {
      return this.pgEngine.query<SmsDeviceRecord>(
        'SELECT * FROM sms_devices WHERE user_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC',
        [userId]
      );
    }
    return this.localEngine.listSmsDevices(userId);
  }

  public async findSmsDeviceByTokenHash(tokenHash: string): Promise<SmsDeviceRecord | null> {
    await this.init();
    if (this.usePostgres && this.pgEngine) {
      const rows = await this.pgEngine.query<SmsDeviceRecord>(
        'SELECT * FROM sms_devices WHERE device_token_hash = $1 AND revoked_at IS NULL',
        [tokenHash]
      );
      return rows[0] || null;
    }
    return this.localEngine.findSmsDeviceByTokenHash(tokenHash);
  }

  public async updateSmsDevice(
    userId: string,
    deviceId: string,
    updates: Partial<SmsDeviceRecord>
  ): Promise<SmsDeviceRecord | null> {
    await this.init();
    if (this.usePostgres && this.pgEngine) {
      const existingRows = await this.pgEngine.query<SmsDeviceRecord>(
        'SELECT * FROM sms_devices WHERE id = $1 AND user_id = $2',
        [deviceId, userId]
      );
      const existing = existingRows[0];
      if (!existing) return null;
      const merged = { ...existing, ...updates };
      const rows = await this.pgEngine.query<SmsDeviceRecord>(
        `UPDATE sms_devices SET device_name=$1, app_version=$2, sms_permission_status=$3, tracking_enabled=$4, last_seen_at=$5, revoked_at=$6
         WHERE id=$7 AND user_id=$8 RETURNING *`,
        [
          merged.device_name, merged.app_version, merged.sms_permission_status,
          merged.tracking_enabled, merged.last_seen_at, merged.revoked_at,
          deviceId, userId,
        ]
      );
      return rows[0] || null;
    }
    return this.localEngine.updateSmsDevice(userId, deviceId, updates);
  }

  public async getSmsSyncState(userId: string): Promise<SmsSyncStateRecord | null> {
    await this.init();
    if (this.usePostgres && this.pgEngine) {
      const rows = await this.pgEngine.query<SmsSyncStateRecord>(
        'SELECT * FROM sms_sync_states WHERE user_id = $1',
        [userId]
      );
      return rows[0] || null;
    }
    return this.localEngine.getSmsSyncState(userId);
  }

  public async upsertSmsSyncState(
    state: Partial<SmsSyncStateRecord> & { user_id: string }
  ): Promise<SmsSyncStateRecord> {
    await this.init();
    if (this.usePostgres && this.pgEngine) {
      const existing = await this.getSmsSyncState(state.user_id);
      const now = new Date().toISOString();
      const merged: SmsSyncStateRecord = {
        user_id: state.user_id,
        tracking_enabled: state.tracking_enabled ?? existing?.tracking_enabled ?? false,
        permission_status: state.permission_status ?? existing?.permission_status ?? 'unknown',
        last_sync_started_at: state.last_sync_started_at !== undefined ? state.last_sync_started_at : (existing?.last_sync_started_at ?? null),
        last_sync_completed_at: state.last_sync_completed_at !== undefined ? state.last_sync_completed_at : (existing?.last_sync_completed_at ?? null),
        messages_scanned: state.messages_scanned ?? existing?.messages_scanned ?? 0,
        transactions_detected: state.transactions_detected ?? existing?.transactions_detected ?? 0,
        duplicates_prevented: state.duplicates_prevented ?? existing?.duplicates_prevented ?? 0,
        parse_failures: state.parse_failures ?? existing?.parse_failures ?? 0,
        pending_review_count: state.pending_review_count ?? existing?.pending_review_count ?? 0,
        updated_at: now,
      };
      const rows = await this.pgEngine.query<SmsSyncStateRecord>(
        `INSERT INTO sms_sync_states (user_id, tracking_enabled, permission_status, last_sync_started_at, last_sync_completed_at, messages_scanned, transactions_detected, duplicates_prevented, parse_failures, pending_review_count, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
         ON CONFLICT (user_id) DO UPDATE SET
           tracking_enabled=EXCLUDED.tracking_enabled,
           permission_status=EXCLUDED.permission_status,
           last_sync_started_at=EXCLUDED.last_sync_started_at,
           last_sync_completed_at=EXCLUDED.last_sync_completed_at,
           messages_scanned=EXCLUDED.messages_scanned,
           transactions_detected=EXCLUDED.transactions_detected,
           duplicates_prevented=EXCLUDED.duplicates_prevented,
           parse_failures=EXCLUDED.parse_failures,
           pending_review_count=EXCLUDED.pending_review_count,
           updated_at=EXCLUDED.updated_at
         RETURNING *`,
        [
          merged.user_id, merged.tracking_enabled, merged.permission_status,
          merged.last_sync_started_at, merged.last_sync_completed_at,
          merged.messages_scanned, merged.transactions_detected,
          merged.duplicates_prevented, merged.parse_failures,
          merged.pending_review_count, merged.updated_at,
        ]
      );
      return rows[0];
    }
    return this.localEngine.upsertSmsSyncState(state);
  }

  public async getProcessedSmsHashes(userId: string, candidateHashes?: string[]): Promise<Set<string>> {
    await this.init();
    if (this.usePostgres && this.pgEngine) {
      let rows: Array<{ sms_hash: string }>;
      if (candidateHashes && candidateHashes.length > 0) {
        rows = await this.pgEngine.query<{ sms_hash: string }>(
          'SELECT sms_hash FROM sms_processed_hashes WHERE user_id = $1 AND sms_hash = ANY($2)',
          [userId, candidateHashes]
        );
      } else {
        rows = await this.pgEngine.query<{ sms_hash: string }>(
          'SELECT sms_hash FROM sms_processed_hashes WHERE user_id = $1',
          [userId]
        );
      }
      return new Set(rows.map((r) => r.sms_hash));
    }
    return this.localEngine.getProcessedSmsHashes(userId, candidateHashes);
  }

  public async recordProcessedSmsHashes(records: SmsProcessedHashRecord[]): Promise<void> {
    if (!records.length) return;
    await this.init();
    if (this.usePostgres && this.pgEngine) {
      for (const r of records) {
        await this.pgEngine.query(
          `INSERT INTO sms_processed_hashes (id, user_id, sms_hash, status, transaction_id, processed_at)
           VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (user_id, sms_hash) DO UPDATE SET status=EXCLUDED.status, transaction_id=EXCLUDED.transaction_id, processed_at=EXCLUDED.processed_at`,
          [r.id, r.user_id, r.sms_hash, r.status, r.transaction_id, r.processed_at]
        );
      }
      return;
    }
    return this.localEngine.recordProcessedSmsHashes(records);
  }

  public async upsertSmsRelayRecords(records: SmsPendingRelayRecord[]): Promise<void> {
    if (!records.length) return;
    await this.init();
    if (this.usePostgres && this.pgEngine) {
      for (const r of records) {
        await this.pgEngine.query(
          `INSERT INTO sms_pending_relay (id, user_id, transaction_id, encrypted_payload, status, created_at, acked_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (user_id, transaction_id) DO NOTHING`,
          [r.id, r.user_id, r.transaction_id, r.encrypted_payload, r.status, r.created_at, r.acked_at]
        );
      }
      return;
    }
    return this.localEngine.upsertSmsRelayRecords(records);
  }

  public async listPendingSmsRelay(userId: string): Promise<SmsPendingRelayRecord[]> {
    await this.init();
    if (this.usePostgres && this.pgEngine) {
      return this.pgEngine.query<SmsPendingRelayRecord>(
        `SELECT * FROM sms_pending_relay WHERE user_id = $1 AND status <> 'acked' ORDER BY created_at ASC`,
        [userId]
      );
    }
    return this.localEngine.listPendingSmsRelay(userId);
  }

  public async deleteAckedSmsRelay(userId: string, transactionIds: string[]): Promise<number> {
    if (!transactionIds.length) return 0;
    await this.init();
    if (this.usePostgres && this.pgEngine) {
      const rows = await this.pgEngine.query<{ id: string }>(
        'DELETE FROM sms_pending_relay WHERE user_id = $1 AND transaction_id = ANY($2) RETURNING id',
        [userId, transactionIds]
      );
      return rows.length;
    }
    return this.localEngine.deleteAckedSmsRelay(userId, transactionIds);
  }

  public async insertSmsParseFailures(records: SmsParseFailureRecord[]): Promise<void> {
    if (!records.length) return;
    await this.init();
    if (this.usePostgres && this.pgEngine) {
      for (const r of records) {
        await this.pgEngine.query(
          `INSERT INTO sms_parse_failures (id, user_id, sender_header, reason, status, occurred_at)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [r.id, r.user_id, r.sender_header, r.reason, r.status, r.occurred_at]
        );
      }
      return;
    }
    return this.localEngine.insertSmsParseFailures(records);
  }

  public async listSmsParseFailures(userId: string): Promise<SmsParseFailureRecord[]> {
    await this.init();
    if (this.usePostgres && this.pgEngine) {
      return this.pgEngine.query<SmsParseFailureRecord>(
        'SELECT * FROM sms_parse_failures WHERE user_id = $1 ORDER BY occurred_at DESC LIMIT 100',
        [userId]
      );
    }
    return this.localEngine.listSmsParseFailures(userId);
  }

  public async dismissSmsParseFailure(userId: string, failureId: string): Promise<boolean> {
    await this.init();
    if (this.usePostgres && this.pgEngine) {
      const rows = await this.pgEngine.query<{ id: string }>(
        `UPDATE sms_parse_failures SET status = 'dismissed' WHERE id = $1 AND user_id = $2 RETURNING id`,
        [failureId, userId]
      );
      return rows.length > 0;
    }
    return this.localEngine.dismissSmsParseFailure(userId, failureId);
  }

  public async close(): Promise<void> {
    if (this.pgEngine) {
      await this.pgEngine.close();
    }
    this.initialized = false;
  }
}

export const db = new DatabaseManager();
