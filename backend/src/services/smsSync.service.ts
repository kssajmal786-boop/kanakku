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

import crypto from 'crypto';
import { v4 as uuidv4 } from 'uuid';

import {
  db,
  type SmsDeviceRecord,
  type SmsParseFailureRecord,
  type SmsPendingRelayRecord,
  type SmsProcessedHashRecord,
} from '../db';
import { encryptToken, decryptToken } from '../utils/crypto';
import { logger } from '../utils/logger';
import { computeSmsHash, parseSmsBatch } from '../parsers/sms/sms.parser';
import { validateBatch } from './normalizer.service';
import type { CanonicalTransaction } from '../types/transaction.types';
import type {
  IncomingSmsMessage,
  SmsDevicePublic,
  SmsPermissionStatus,
  SmsSyncStatusResponse,
} from '../types/sms.types';

const DEVICE_TOKEN_PREFIX = 'smsdev_';

export function hashDeviceToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

function toPublicDevice(d: SmsDeviceRecord): SmsDevicePublic {
  return {
    id: d.id,
    deviceName: d.device_name,
    platform: d.platform,
    appVersion: d.app_version,
    smsPermissionStatus: d.sms_permission_status,
    trackingEnabled: d.tracking_enabled,
    lastSeenAt: d.last_seen_at,
    createdAt: d.created_at,
  };
}

export async function registerSmsDevice(params: {
  userId: string;
  deviceName: string;
  platform?: string;
  appVersion?: string;
  smsPermissionStatus?: SmsPermissionStatus;
}): Promise<{ device: SmsDevicePublic; deviceToken: string }> {
  const now = new Date().toISOString();
  const rawToken = `${DEVICE_TOKEN_PREFIX}${crypto.randomBytes(32).toString('hex')}`;
  const tokenHash = hashDeviceToken(rawToken);
  const deviceId = `dev_${uuidv4().replace(/-/g, '').slice(0, 20)}`;

  const existingState = await db.getSmsSyncState(params.userId);
  const trackingEnabled = existingState?.tracking_enabled ?? false;

  const record: SmsDeviceRecord = {
    id: deviceId,
    user_id: params.userId,
    device_name: params.deviceName.trim().substring(0, 120) || 'Android Device',
    platform: (params.platform || 'android').trim().substring(0, 32),
    app_version: params.appVersion?.trim().substring(0, 32) || null,
    device_token_hash: tokenHash,
    sms_permission_status: params.smsPermissionStatus || 'unknown',
    tracking_enabled: trackingEnabled,
    last_seen_at: now,
    created_at: now,
    revoked_at: null,
  };

  await db.createSmsDevice(record);
  await db.upsertSmsSyncState({
    user_id: params.userId,
    tracking_enabled: trackingEnabled,
    permission_status: params.smsPermissionStatus || existingState?.permission_status || 'unknown',
  });

  logger.info('SMS companion device registered', { userId: params.userId, deviceId });
  return { device: toPublicDevice(record), deviceToken: rawToken };
}

export async function authenticateSmsDeviceToken(rawToken: string): Promise<SmsDeviceRecord | null> {
  if (!rawToken || !rawToken.startsWith(DEVICE_TOKEN_PREFIX)) return null;
  const tokenHash = hashDeviceToken(rawToken.trim());
  return db.findSmsDeviceByTokenHash(tokenHash);
}

export async function listUserSmsDevices(userId: string): Promise<SmsDevicePublic[]> {
  const rows = await db.listSmsDevices(userId);
  return rows.map(toPublicDevice);
}

export async function revokeSmsDevice(userId: string, deviceId: string): Promise<boolean> {
  const now = new Date().toISOString();
  const updated = await db.updateSmsDevice(userId, deviceId, {
    revoked_at: now,
    tracking_enabled: false,
  });
  if (!updated) return false;

  const remaining = await db.listSmsDevices(userId);
  if (remaining.length === 0) {
    await db.upsertSmsSyncState({
      user_id: userId,
      tracking_enabled: false,
      permission_status: 'unknown',
    });
  }
  logger.info('SMS companion device revoked', { userId, deviceId });
  return true;
}

export async function updateSmsSettings(params: {
  userId: string;
  trackingEnabled?: boolean;
  permissionStatus?: SmsPermissionStatus;
  deviceId?: string;
}): Promise<SmsSyncStatusResponse> {
  const existing = await db.getSmsSyncState(params.userId);
  const nextTracking = params.trackingEnabled !== undefined
    ? params.trackingEnabled
    : (existing?.tracking_enabled ?? false);
  const nextPerm = params.permissionStatus ?? existing?.permission_status ?? 'unknown';

  await db.upsertSmsSyncState({
    user_id: params.userId,
    tracking_enabled: nextTracking,
    permission_status: nextPerm,
  });

  if (params.deviceId) {
    await db.updateSmsDevice(params.userId, params.deviceId, {
      tracking_enabled: nextTracking,
      sms_permission_status: nextPerm,
      last_seen_at: new Date().toISOString(),
    });
  } else if (params.trackingEnabled !== undefined) {
    // Propagate global toggle to all active devices for this user
    const devices = await db.listSmsDevices(params.userId);
    for (const d of devices) {
      await db.updateSmsDevice(params.userId, d.id, { tracking_enabled: nextTracking });
    }
  }

  return getSmsStatus(params.userId);
}

export async function getSmsStatus(userId: string): Promise<SmsSyncStatusResponse> {
  const [state, devices, pending] = await Promise.all([
    db.getSmsSyncState(userId),
    db.listSmsDevices(userId),
    db.listPendingSmsRelay(userId),
  ]);

  const pendingReviewCount = pending.filter((p) => p.status === 'review').length;

  return {
    trackingEnabled: state?.tracking_enabled ?? false,
    permissionStatus: state?.permission_status ?? 'unknown',
    connectedDevices: devices.map(toPublicDevice),
    lastSyncAt: state?.last_sync_completed_at ?? null,
    messagesScanned: state?.messages_scanned ?? 0,
    transactionsDetected: state?.transactions_detected ?? 0,
    duplicatesPrevented: state?.duplicates_prevented ?? 0,
    parseFailures: state?.parse_failures ?? 0,
    pendingCount: pending.length,
    pendingReviewCount,
  };
}

export async function ingestSmsBatch(params: {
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
}> {
  const now = new Date().toISOString();
  const state = await db.getSmsSyncState(params.userId);

  if (!state?.tracking_enabled) {
    const err = new Error('SMS_TRACKING_DISABLED') as Error & { code?: string };
    err.code = 'SMS_TRACKING_DISABLED';
    throw err;
  }

  if (params.deviceId) {
    await db.updateSmsDevice(params.userId, params.deviceId, { last_seen_at: now });
  }

  // Filter out messages already processed for this user (idempotent sync)
  const candidateHashes = params.messages.map((m) => computeSmsHash(m));
  const seenHashes = await db.getProcessedSmsHashes(params.userId, candidateHashes);

  const unseenMessages: IncomingSmsMessage[] = [];
  const seenInRequest = new Set<string>();
  let alreadyProcessed = 0;

  for (let i = 0; i < params.messages.length; i++) {
    const h = candidateHashes[i];
    if (seenHashes.has(h) || seenInRequest.has(h)) {
      alreadyProcessed++;
      continue;
    }
    seenInRequest.add(h);
    unseenMessages.push({ ...params.messages[i], clientHash: h });
  }

  const summary = await parseSmsBatch(unseenMessages, {
    useGeminiFallback: !!params.useGeminiFallback,
  });

  // Validate & strip any raw fields before encrypting to ephemeral relay
  const { valid: validParsed } = validateBatch(summary.parsed);
  const { valid: validReview } = validateBatch(summary.review);

  const relayRecords: SmsPendingRelayRecord[] = [
    ...validParsed.map((txn) => ({
      id: `rel_${uuidv4().replace(/-/g, '').slice(0, 20)}`,
      user_id: params.userId,
      transaction_id: txn.id,
      encrypted_payload: encryptToken(JSON.stringify(txn)),
      status: 'pending' as const,
      created_at: now,
      acked_at: null,
    })),
    ...validReview.map((txn) => ({
      id: `rel_${uuidv4().replace(/-/g, '').slice(0, 20)}`,
      user_id: params.userId,
      transaction_id: txn.id,
      encrypted_payload: encryptToken(JSON.stringify(txn)),
      status: 'review' as const,
      created_at: now,
      acked_at: null,
    })),
  ];

  const hashRecords: SmsProcessedHashRecord[] = summary.hashesToRecord.map((h) => ({
    id: `${params.userId}_${h.smsHash.slice(0, 32)}`,
    user_id: params.userId,
    sms_hash: h.smsHash,
    status: h.status,
    transaction_id: h.transactionId,
    processed_at: now,
  }));

  const failureRecords: SmsParseFailureRecord[] = summary.parseErrors.map((e) => ({
    id: `sfail_${uuidv4().replace(/-/g, '').slice(0, 20)}`,
    user_id: params.userId,
    sender_header: e.senderHeader,
    reason: e.reason,
    status: 'open' as const,
    occurred_at: now,
  }));

  await Promise.all([
    db.upsertSmsRelayRecords(relayRecords),
    db.recordProcessedSmsHashes(hashRecords),
    db.insertSmsParseFailures(failureRecords),
  ]);

  const detectedCount = validParsed.length + validReview.length;
  await db.upsertSmsSyncState({
    user_id: params.userId,
    last_sync_started_at: now,
    last_sync_completed_at: now,
    messages_scanned: (state.messages_scanned || 0) + params.messages.length,
    transactions_detected: (state.transactions_detected || 0) + detectedCount,
    duplicates_prevented: (state.duplicates_prevented || 0) + alreadyProcessed,
    parse_failures: (state.parse_failures || 0) + failureRecords.length,
    pending_review_count: (await db.listPendingSmsRelay(params.userId)).filter((r) => r.status === 'review').length,
  });

  logger.info('SMS batch ingested into ephemeral encrypted relay', {
    userId: params.userId,
    scanned: params.messages.length,
    alreadyProcessed,
    detected: detectedCount,
    ignored: summary.ignoredCount,
    failedTransactions: summary.failedTxnCount,
    parseErrors: failureRecords.length,
  });

  return {
    accepted: true,
    scanned: params.messages.length,
    alreadyProcessed,
    detected: validParsed.length,
    needsReview: validReview.length,
    ignored: summary.ignoredCount,
    failedTransactions: summary.failedTxnCount,
    parseErrors: failureRecords.length,
    syncedAt: now,
  };
}

export async function getPendingRelayedTransactions(userId: string): Promise<{
  transactions: CanonicalTransaction[];
  reviewTransactions: CanonicalTransaction[];
}> {
  const rows = await db.listPendingSmsRelay(userId);
  const transactions: CanonicalTransaction[] = [];
  const reviewTransactions: CanonicalTransaction[] = [];

  for (const row of rows) {
    try {
      const decrypted = JSON.parse(decryptToken(row.encrypted_payload)) as CanonicalTransaction;
      if (row.status === 'review') {
        reviewTransactions.push(decrypted);
      } else {
        transactions.push(decrypted);
      }
    } catch (err) {
      logger.warn('Failed to decrypt relayed SMS transaction', { userId, relayId: row.id });
    }
  }

  return { transactions, reviewTransactions };
}

export async function ackRelayedTransactions(params: {
  userId: string;
  transactionIds: string[];
  duplicatesPrevented?: number;
}): Promise<{ deleted: number; duplicatesPreventedTotal: number }> {
  const deleted = await db.deleteAckedSmsRelay(params.userId, params.transactionIds);
  const state = await db.getSmsSyncState(params.userId);
  const dupAdd = Math.max(0, Math.round(params.duplicatesPrevented || 0));
  const newDupTotal = (state?.duplicates_prevented || 0) + dupAdd;
  const remaining = await db.listPendingSmsRelay(params.userId);

  await db.upsertSmsSyncState({
    user_id: params.userId,
    duplicates_prevented: newDupTotal,
    pending_review_count: remaining.filter((r) => r.status === 'review').length,
    last_sync_completed_at: new Date().toISOString(),
  });

  return { deleted, duplicatesPreventedTotal: newDupTotal };
}

export async function getSmsHistory(userId: string) {
  const [state, failures, devices] = await Promise.all([
    db.getSmsSyncState(userId),
    db.listSmsParseFailures(userId),
    db.listSmsDevices(userId),
  ]);
  return {
    lastSyncAt: state?.last_sync_completed_at ?? null,
    messagesScanned: state?.messages_scanned ?? 0,
    transactionsDetected: state?.transactions_detected ?? 0,
    duplicatesPrevented: state?.duplicates_prevented ?? 0,
    parseFailuresCount: state?.parse_failures ?? 0,
    devices: devices.map(toPublicDevice),
    failures,
  };
}
