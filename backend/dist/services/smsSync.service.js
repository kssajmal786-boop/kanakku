"use strict";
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
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.hashDeviceToken = hashDeviceToken;
exports.registerSmsDevice = registerSmsDevice;
exports.authenticateSmsDeviceToken = authenticateSmsDeviceToken;
exports.listUserSmsDevices = listUserSmsDevices;
exports.revokeSmsDevice = revokeSmsDevice;
exports.updateSmsSettings = updateSmsSettings;
exports.getSmsStatus = getSmsStatus;
exports.ingestSmsBatch = ingestSmsBatch;
exports.getPendingRelayedTransactions = getPendingRelayedTransactions;
exports.ackRelayedTransactions = ackRelayedTransactions;
exports.getSmsHistory = getSmsHistory;
const crypto_1 = __importDefault(require("crypto"));
const uuid_1 = require("uuid");
const db_1 = require("../db");
const crypto_2 = require("../utils/crypto");
const logger_1 = require("../utils/logger");
const sms_parser_1 = require("../parsers/sms/sms.parser");
const normalizer_service_1 = require("./normalizer.service");
const DEVICE_TOKEN_PREFIX = 'smsdev_';
function hashDeviceToken(rawToken) {
    return crypto_1.default.createHash('sha256').update(rawToken).digest('hex');
}
function toPublicDevice(d) {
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
async function registerSmsDevice(params) {
    const now = new Date().toISOString();
    const rawToken = `${DEVICE_TOKEN_PREFIX}${crypto_1.default.randomBytes(32).toString('hex')}`;
    const tokenHash = hashDeviceToken(rawToken);
    const deviceId = `dev_${(0, uuid_1.v4)().replace(/-/g, '').slice(0, 20)}`;
    const existingState = await db_1.db.getSmsSyncState(params.userId);
    const trackingEnabled = existingState?.tracking_enabled ?? false;
    const record = {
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
    await db_1.db.createSmsDevice(record);
    await db_1.db.upsertSmsSyncState({
        user_id: params.userId,
        tracking_enabled: trackingEnabled,
        permission_status: params.smsPermissionStatus || existingState?.permission_status || 'unknown',
    });
    logger_1.logger.info('SMS companion device registered', { userId: params.userId, deviceId });
    return { device: toPublicDevice(record), deviceToken: rawToken };
}
async function authenticateSmsDeviceToken(rawToken) {
    if (!rawToken || !rawToken.startsWith(DEVICE_TOKEN_PREFIX))
        return null;
    const tokenHash = hashDeviceToken(rawToken.trim());
    return db_1.db.findSmsDeviceByTokenHash(tokenHash);
}
async function listUserSmsDevices(userId) {
    const rows = await db_1.db.listSmsDevices(userId);
    return rows.map(toPublicDevice);
}
async function revokeSmsDevice(userId, deviceId) {
    const now = new Date().toISOString();
    const updated = await db_1.db.updateSmsDevice(userId, deviceId, {
        revoked_at: now,
        tracking_enabled: false,
    });
    if (!updated)
        return false;
    const remaining = await db_1.db.listSmsDevices(userId);
    if (remaining.length === 0) {
        await db_1.db.upsertSmsSyncState({
            user_id: userId,
            tracking_enabled: false,
            permission_status: 'unknown',
        });
    }
    logger_1.logger.info('SMS companion device revoked', { userId, deviceId });
    return true;
}
async function updateSmsSettings(params) {
    const existing = await db_1.db.getSmsSyncState(params.userId);
    const nextTracking = params.trackingEnabled !== undefined
        ? params.trackingEnabled
        : (existing?.tracking_enabled ?? false);
    const nextPerm = params.permissionStatus ?? existing?.permission_status ?? 'unknown';
    await db_1.db.upsertSmsSyncState({
        user_id: params.userId,
        tracking_enabled: nextTracking,
        permission_status: nextPerm,
    });
    if (params.deviceId) {
        await db_1.db.updateSmsDevice(params.userId, params.deviceId, {
            tracking_enabled: nextTracking,
            sms_permission_status: nextPerm,
            last_seen_at: new Date().toISOString(),
        });
    }
    else if (params.trackingEnabled !== undefined) {
        // Propagate global toggle to all active devices for this user
        const devices = await db_1.db.listSmsDevices(params.userId);
        for (const d of devices) {
            await db_1.db.updateSmsDevice(params.userId, d.id, { tracking_enabled: nextTracking });
        }
    }
    return getSmsStatus(params.userId);
}
async function getSmsStatus(userId) {
    const [state, devices, pending] = await Promise.all([
        db_1.db.getSmsSyncState(userId),
        db_1.db.listSmsDevices(userId),
        db_1.db.listPendingSmsRelay(userId),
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
async function ingestSmsBatch(params) {
    const now = new Date().toISOString();
    const state = await db_1.db.getSmsSyncState(params.userId);
    if (!state?.tracking_enabled) {
        const err = new Error('SMS_TRACKING_DISABLED');
        err.code = 'SMS_TRACKING_DISABLED';
        throw err;
    }
    if (params.deviceId) {
        await db_1.db.updateSmsDevice(params.userId, params.deviceId, { last_seen_at: now });
    }
    // Filter out messages already processed for this user (idempotent sync)
    const candidateHashes = params.messages.map((m) => (0, sms_parser_1.computeSmsHash)(m));
    const seenHashes = await db_1.db.getProcessedSmsHashes(params.userId, candidateHashes);
    const unseenMessages = [];
    const seenInRequest = new Set();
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
    const summary = await (0, sms_parser_1.parseSmsBatch)(unseenMessages, {
        useGeminiFallback: !!params.useGeminiFallback,
    });
    // Validate & strip any raw fields before encrypting to ephemeral relay
    const { valid: validParsed } = (0, normalizer_service_1.validateBatch)(summary.parsed);
    const { valid: validReview } = (0, normalizer_service_1.validateBatch)(summary.review);
    const relayRecords = [
        ...validParsed.map((txn) => ({
            id: `rel_${(0, uuid_1.v4)().replace(/-/g, '').slice(0, 20)}`,
            user_id: params.userId,
            transaction_id: txn.id,
            encrypted_payload: (0, crypto_2.encryptToken)(JSON.stringify(txn)),
            status: 'pending',
            created_at: now,
            acked_at: null,
        })),
        ...validReview.map((txn) => ({
            id: `rel_${(0, uuid_1.v4)().replace(/-/g, '').slice(0, 20)}`,
            user_id: params.userId,
            transaction_id: txn.id,
            encrypted_payload: (0, crypto_2.encryptToken)(JSON.stringify(txn)),
            status: 'review',
            created_at: now,
            acked_at: null,
        })),
    ];
    const hashRecords = summary.hashesToRecord.map((h) => ({
        id: `${params.userId}_${h.smsHash.slice(0, 32)}`,
        user_id: params.userId,
        sms_hash: h.smsHash,
        status: h.status,
        transaction_id: h.transactionId,
        processed_at: now,
    }));
    const failureRecords = summary.parseErrors.map((e) => ({
        id: `sfail_${(0, uuid_1.v4)().replace(/-/g, '').slice(0, 20)}`,
        user_id: params.userId,
        sender_header: e.senderHeader,
        reason: e.reason,
        status: 'open',
        occurred_at: now,
    }));
    await Promise.all([
        db_1.db.upsertSmsRelayRecords(relayRecords),
        db_1.db.recordProcessedSmsHashes(hashRecords),
        db_1.db.insertSmsParseFailures(failureRecords),
    ]);
    const detectedCount = validParsed.length + validReview.length;
    await db_1.db.upsertSmsSyncState({
        user_id: params.userId,
        last_sync_started_at: now,
        last_sync_completed_at: now,
        messages_scanned: (state.messages_scanned || 0) + params.messages.length,
        transactions_detected: (state.transactions_detected || 0) + detectedCount,
        duplicates_prevented: (state.duplicates_prevented || 0) + alreadyProcessed,
        parse_failures: (state.parse_failures || 0) + failureRecords.length,
        pending_review_count: (await db_1.db.listPendingSmsRelay(params.userId)).filter((r) => r.status === 'review').length,
    });
    logger_1.logger.info('SMS batch ingested into ephemeral encrypted relay', {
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
async function getPendingRelayedTransactions(userId) {
    const rows = await db_1.db.listPendingSmsRelay(userId);
    const transactions = [];
    const reviewTransactions = [];
    for (const row of rows) {
        try {
            const decrypted = JSON.parse((0, crypto_2.decryptToken)(row.encrypted_payload));
            if (row.status === 'review') {
                reviewTransactions.push(decrypted);
            }
            else {
                transactions.push(decrypted);
            }
        }
        catch (err) {
            logger_1.logger.warn('Failed to decrypt relayed SMS transaction', { userId, relayId: row.id });
        }
    }
    return { transactions, reviewTransactions };
}
async function ackRelayedTransactions(params) {
    const deleted = await db_1.db.deleteAckedSmsRelay(params.userId, params.transactionIds);
    const state = await db_1.db.getSmsSyncState(params.userId);
    const dupAdd = Math.max(0, Math.round(params.duplicatesPrevented || 0));
    const newDupTotal = (state?.duplicates_prevented || 0) + dupAdd;
    const remaining = await db_1.db.listPendingSmsRelay(params.userId);
    await db_1.db.upsertSmsSyncState({
        user_id: params.userId,
        duplicates_prevented: newDupTotal,
        pending_review_count: remaining.filter((r) => r.status === 'review').length,
        last_sync_completed_at: new Date().toISOString(),
    });
    return { deleted, duplicatesPreventedTotal: newDupTotal };
}
async function getSmsHistory(userId) {
    const [state, failures, devices] = await Promise.all([
        db_1.db.getSmsSyncState(userId),
        db_1.db.listSmsParseFailures(userId),
        db_1.db.listSmsDevices(userId),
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
//# sourceMappingURL=smsSync.service.js.map