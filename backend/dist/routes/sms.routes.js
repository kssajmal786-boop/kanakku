"use strict";
/**
 * SMS Integration Routes
 * ─────────────────────────────────────────────────────────────────────────
 * Mounted at /sms (and /api/sms via apiRouter in app.ts).
 *
 * Security & Privacy:
 *   • PWA routes require user JWT (requireAuth).
 *   • Android companion routes accept either user JWT OR a scoped revocable
 *     device token (`X-Device-Token` or `Authorization: Bearer smsdev_...`).
 *   • Raw SMS bodies are processed ONLY in memory and NEVER stored or logged.
 *   • Relayed transaction payloads are AES-256-GCM encrypted and deleted
 *     immediately once the user's PWA acknowledges import into IndexedDB.
 * ─────────────────────────────────────────────────────────────────────────
 */
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const auth_middleware_1 = require("../middleware/auth.middleware");
const rateLimit_middleware_1 = require("../middleware/rateLimit.middleware");
const response_1 = require("../utils/response");
const smsSync_service_1 = require("../services/smsSync.service");
const deduplication_service_1 = require("../services/deduplication.service");
const normalizer_service_1 = require("../services/normalizer.service");
const sms_parser_1 = require("../parsers/sms/sms.parser");
const db_1 = require("../db");
const logger_1 = require("../utils/logger");
const router = (0, express_1.Router)();
/**
 * Authenticates either a scoped Android device token (`smsdev_...`) OR
 * a standard user JWT session. Strictly isolates every request to its owner.
 */
async function requireSmsOrUserAuth(req, res, next) {
    const deviceHeader = req.headers['x-device-token'];
    const authHeader = req.headers.authorization;
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const candidateDeviceToken = typeof deviceHeader === 'string' && deviceHeader.trim()
        ? deviceHeader.trim()
        : bearerToken.startsWith('smsdev_')
            ? bearerToken
            : '';
    if (candidateDeviceToken) {
        try {
            const device = await (0, smsSync_service_1.authenticateSmsDeviceToken)(candidateDeviceToken);
            if (!device) {
                (0, response_1.sendError)(res, 'Invalid or revoked device token', 401, 'INVALID_DEVICE_TOKEN');
                return;
            }
            req.smsAuth = { userId: device.user_id, deviceId: device.id };
            return next();
        }
        catch (err) {
            logger_1.logger.error('Device token authentication error', { error: err.message });
            (0, response_1.sendError)(res, 'Authentication failed', 500);
            return;
        }
    }
    // Fallback to standard JWT auth for PWA users
    (0, auth_middleware_1.requireAuth)(req, res, () => {
        if (req.user?.userId) {
            req.smsAuth = { userId: req.user.userId };
        }
        next();
    });
}
// ── POST /sms/devices/register (User JWT only) ────────────────────────────────
router.post('/devices/register', auth_middleware_1.requireAuth, rateLimit_middleware_1.generalRateLimiter, async (req, res) => {
    const { deviceName, platform, appVersion, smsPermissionStatus } = req.body;
    if (!deviceName || typeof deviceName !== 'string' || deviceName.trim().length === 0) {
        (0, response_1.sendError)(res, 'deviceName is required', 400, 'MISSING_DEVICE_NAME');
        return;
    }
    const validPerm = smsPermissionStatus === 'granted' || smsPermissionStatus === 'denied'
        ? smsPermissionStatus
        : 'unknown';
    try {
        const result = await (0, smsSync_service_1.registerSmsDevice)({
            userId: req.user.userId,
            deviceName,
            platform,
            appVersion,
            smsPermissionStatus: validPerm,
        });
        (0, response_1.sendSuccess)(res, result, 201);
    }
    catch (err) {
        logger_1.logger.error('Failed to register SMS device', { userId: req.user.userId, error: err.message });
        (0, response_1.sendError)(res, 'Failed to register device', 500);
    }
});
// ── GET /sms/devices (User JWT only) ──────────────────────────────────────────
router.get('/devices', auth_middleware_1.requireAuth, rateLimit_middleware_1.generalRateLimiter, async (req, res) => {
    const devices = await (0, smsSync_service_1.listUserSmsDevices)(req.user.userId);
    (0, response_1.sendSuccess)(res, { devices });
});
// ── DELETE /sms/devices/:deviceId (User JWT only) ─────────────────────────────
router.delete('/devices/:deviceId', auth_middleware_1.requireAuth, rateLimit_middleware_1.generalRateLimiter, async (req, res) => {
    const revoked = await (0, smsSync_service_1.revokeSmsDevice)(req.user.userId, req.params.deviceId);
    if (!revoked) {
        (0, response_1.sendError)(res, 'Device not found', 404, 'DEVICE_NOT_FOUND');
        return;
    }
    (0, response_1.sendSuccess)(res, { revoked: true, deviceId: req.params.deviceId });
});
// ── POST /sms/settings (User JWT or Device Token) ─────────────────────────────
router.post('/settings', requireSmsOrUserAuth, rateLimit_middleware_1.generalRateLimiter, async (req, res) => {
    const { trackingEnabled, permissionStatus } = req.body;
    if (trackingEnabled !== undefined && typeof trackingEnabled !== 'boolean') {
        (0, response_1.sendError)(res, 'trackingEnabled must be a boolean', 400, 'INVALID_SETTING');
        return;
    }
    if (permissionStatus !== undefined &&
        !['granted', 'denied', 'unknown'].includes(permissionStatus)) {
        (0, response_1.sendError)(res, 'permissionStatus must be granted, denied, or unknown', 400, 'INVALID_PERMISSION_STATUS');
        return;
    }
    const status = await (0, smsSync_service_1.updateSmsSettings)({
        userId: req.smsAuth.userId,
        deviceId: req.smsAuth.deviceId,
        trackingEnabled,
        permissionStatus,
    });
    (0, response_1.sendSuccess)(res, status);
});
// ── GET /sms/status (User JWT or Device Token) ────────────────────────────────
router.get('/status', requireSmsOrUserAuth, rateLimit_middleware_1.generalRateLimiter, async (req, res) => {
    const status = await (0, smsSync_service_1.getSmsStatus)(req.smsAuth.userId);
    (0, response_1.sendSuccess)(res, status);
});
// ── POST /sms/upload (Device Token or User JWT) ───────────────────────────────
router.post('/upload', requireSmsOrUserAuth, rateLimit_middleware_1.gmailSyncRateLimiter, async (req, res) => {
    const { messages, useGeminiFallback = false } = req.body;
    if (!Array.isArray(messages)) {
        (0, response_1.sendError)(res, 'messages array is required', 400, 'INVALID_MESSAGES');
        return;
    }
    if (messages.length > 200) {
        (0, response_1.sendError)(res, 'Maximum 200 messages per upload batch', 400, 'BATCH_TOO_LARGE');
        return;
    }
    for (const msg of messages) {
        if (!msg || typeof msg.sender !== 'string' || typeof msg.body !== 'string') {
            (0, response_1.sendError)(res, 'Each message must include string sender and body', 400, 'INVALID_MESSAGE_SHAPE');
            return;
        }
        if (msg.body.length > 2000) {
            (0, response_1.sendError)(res, 'Message body exceeds maximum length (2000 chars)', 400, 'MESSAGE_TOO_LONG');
            return;
        }
    }
    try {
        const result = await (0, smsSync_service_1.ingestSmsBatch)({
            userId: req.smsAuth.userId,
            deviceId: req.smsAuth.deviceId,
            messages,
            useGeminiFallback: !!useGeminiFallback,
        });
        (0, response_1.sendSuccess)(res, result);
    }
    catch (err) {
        const code = err.code;
        if (code === 'SMS_TRACKING_DISABLED') {
            (0, response_1.sendError)(res, 'SMS tracking is currently disabled for this account.', 403, 'SMS_TRACKING_DISABLED');
            return;
        }
        logger_1.logger.error('SMS upload failed', { userId: req.smsAuth.userId, error: err.message });
        (0, response_1.sendError)(res, 'Failed to process SMS batch', 500, 'SMS_UPLOAD_FAILED');
    }
});
// ── GET /sms/pending (User JWT only — PWA pulls & imports into IndexedDB) ─────
router.get('/pending', auth_middleware_1.requireAuth, rateLimit_middleware_1.generalRateLimiter, async (req, res) => {
    const data = await (0, smsSync_service_1.getPendingRelayedTransactions)(req.user.userId);
    (0, response_1.sendSuccess)(res, data);
});
// ── POST /sms/ack (User JWT only — deletes relayed payloads after import) ─────
router.post('/ack', auth_middleware_1.requireAuth, rateLimit_middleware_1.generalRateLimiter, async (req, res) => {
    const { transactionIds, duplicatesPrevented = 0 } = req.body;
    if (!Array.isArray(transactionIds)) {
        (0, response_1.sendError)(res, 'transactionIds array is required', 400, 'INVALID_TRANSACTION_IDS');
        return;
    }
    const result = await (0, smsSync_service_1.ackRelayedTransactions)({
        userId: req.user.userId,
        transactionIds: transactionIds.filter((id) => typeof id === 'string'),
        duplicatesPrevented,
    });
    (0, response_1.sendSuccess)(res, result);
});
// ── GET /sms/history (User JWT only) ──────────────────────────────────────────
router.get('/history', auth_middleware_1.requireAuth, rateLimit_middleware_1.generalRateLimiter, async (req, res) => {
    const history = await (0, smsSync_service_1.getSmsHistory)(req.user.userId);
    (0, response_1.sendSuccess)(res, history);
});
// ── POST /sms/deduplicate (User JWT only — reusable cross-source merge) ───────
router.post('/deduplicate', auth_middleware_1.requireAuth, rateLimit_middleware_1.generalRateLimiter, (req, res) => {
    const { incoming = [], existing = [] } = req.body;
    if (!Array.isArray(incoming) || !Array.isArray(existing)) {
        (0, response_1.sendError)(res, 'incoming and existing must be arrays', 400, 'INVALID_INPUT');
        return;
    }
    const { valid: validIncoming } = (0, normalizer_service_1.validateBatch)(incoming);
    const { valid: validExisting } = (0, normalizer_service_1.validateBatch)(existing);
    const result = (0, deduplication_service_1.deduplicateAndMergeBatch)(validIncoming, validExisting);
    (0, response_1.sendSuccess)(res, result);
});
// ── POST /sms/parse-preview (User JWT only — in-browser pasted SMS import) ───
/**
 * Parses user-pasted financial SMS alerts strictly in memory (nothing stored
 * on the server, no device pairing required) so users can test/import bank
 * alerts directly from the web app / PWA when the Android companion app is
 * not installed. Reuses the exact same OTP/promo filter and modular parser.
 */
router.post('/parse-preview', auth_middleware_1.requireAuth, rateLimit_middleware_1.generalRateLimiter, async (req, res) => {
    const { messages, useGeminiFallback = false } = req.body;
    if (!Array.isArray(messages) || messages.length === 0) {
        (0, response_1.sendError)(res, 'messages array is required', 400, 'INVALID_MESSAGES');
        return;
    }
    if (messages.length > 50) {
        (0, response_1.sendError)(res, 'Maximum 50 pasted messages per request', 400, 'BATCH_TOO_LARGE');
        return;
    }
    for (const msg of messages) {
        if (!msg || typeof msg.sender !== 'string' || typeof msg.body !== 'string') {
            (0, response_1.sendError)(res, 'Each message must include string sender and body', 400, 'INVALID_MESSAGE_SHAPE');
            return;
        }
        if (msg.body.length > 2000) {
            (0, response_1.sendError)(res, 'Message body exceeds maximum length (2000 chars)', 400, 'MESSAGE_TOO_LONG');
            return;
        }
    }
    try {
        const summary = await (0, sms_parser_1.parseSmsBatch)(messages, {
            useGeminiFallback: !!useGeminiFallback,
        });
        const { valid: validParsed } = (0, normalizer_service_1.validateBatch)(summary.parsed);
        const { valid: validReview } = (0, normalizer_service_1.validateBatch)(summary.review);
        (0, response_1.sendSuccess)(res, {
            transactions: validParsed,
            reviewTransactions: validReview,
            ignoredCount: summary.ignoredCount,
            failedTxnCount: summary.failedTxnCount,
            parseErrors: summary.parseErrors,
        });
    }
    catch (err) {
        logger_1.logger.error('SMS parse-preview failed', { userId: req.user.userId, error: err.message });
        (0, response_1.sendError)(res, 'Failed to parse SMS messages', 500, 'SMS_PARSE_FAILED');
    }
});
// ── POST /sms/failures/dismiss (User JWT only) ────────────────────────────────
router.post('/failures/dismiss', auth_middleware_1.requireAuth, rateLimit_middleware_1.generalRateLimiter, async (req, res) => {
    const { failureId } = req.body;
    if (!failureId || typeof failureId !== 'string') {
        (0, response_1.sendError)(res, 'failureId is required', 400, 'MISSING_FAILURE_ID');
        return;
    }
    const ok = await db_1.db.dismissSmsParseFailure(req.user.userId, failureId);
    if (!ok) {
        (0, response_1.sendError)(res, 'Failure record not found', 404, 'FAILURE_NOT_FOUND');
        return;
    }
    (0, response_1.sendSuccess)(res, { dismissed: true, failureId });
});
exports.default = router;
//# sourceMappingURL=sms.routes.js.map