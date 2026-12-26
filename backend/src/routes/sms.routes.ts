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

import { Router, Request, Response, NextFunction } from 'express';
import { requireAuth } from '../middleware/auth.middleware';
import { generalRateLimiter, gmailSyncRateLimiter } from '../middleware/rateLimit.middleware';
import { sendSuccess, sendError } from '../utils/response';
import {
  registerSmsDevice,
  authenticateSmsDeviceToken,
  listUserSmsDevices,
  revokeSmsDevice,
  updateSmsSettings,
  getSmsStatus,
  ingestSmsBatch,
  getPendingRelayedTransactions,
  ackRelayedTransactions,
  getSmsHistory,
} from '../services/smsSync.service';
import { deduplicateAndMergeBatch } from '../services/deduplication.service';
import { validateBatch } from '../services/normalizer.service';
import { parseSmsBatch } from '../parsers/sms/sms.parser';
import { db } from '../db';
import { logger } from '../utils/logger';
import type { CanonicalTransaction } from '../types/transaction.types';
import type { IncomingSmsMessage, SmsPermissionStatus } from '../types/sms.types';

const router = Router();

interface SmsAuthContext {
  userId: string;
  deviceId?: string;
}

/**
 * Authenticates either a scoped Android device token (`smsdev_...`) OR
 * a standard user JWT session. Strictly isolates every request to its owner.
 */
async function requireSmsOrUserAuth(
  req: Request & { smsAuth?: SmsAuthContext },
  res: Response,
  next: NextFunction
): Promise<void> {
  const deviceHeader = req.headers['x-device-token'];
  const authHeader = req.headers.authorization;
  const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';

  const candidateDeviceToken =
    typeof deviceHeader === 'string' && deviceHeader.trim()
      ? deviceHeader.trim()
      : bearerToken.startsWith('smsdev_')
        ? bearerToken
        : '';

  if (candidateDeviceToken) {
    try {
      const device = await authenticateSmsDeviceToken(candidateDeviceToken);
      if (!device) {
        sendError(res, 'Invalid or revoked device token', 401, 'INVALID_DEVICE_TOKEN');
        return;
      }
      req.smsAuth = { userId: device.user_id, deviceId: device.id };
      return next();
    } catch (err) {
      logger.error('Device token authentication error', { error: (err as Error).message });
      sendError(res, 'Authentication failed', 500);
      return;
    }
  }

  // Fallback to standard JWT auth for PWA users
  requireAuth(req, res, () => {
    if (req.user?.userId) {
      req.smsAuth = { userId: req.user.userId };
    }
    next();
  });
}

// ── POST /sms/devices/register (User JWT only) ────────────────────────────────
router.post('/devices/register', requireAuth, generalRateLimiter, async (req: Request, res: Response): Promise<void> => {
  const { deviceName, platform, appVersion, smsPermissionStatus } = req.body as {
    deviceName?: string;
    platform?: string;
    appVersion?: string;
    smsPermissionStatus?: SmsPermissionStatus;
  };

  if (!deviceName || typeof deviceName !== 'string' || deviceName.trim().length === 0) {
    sendError(res, 'deviceName is required', 400, 'MISSING_DEVICE_NAME');
    return;
  }

  const validPerm: SmsPermissionStatus =
    smsPermissionStatus === 'granted' || smsPermissionStatus === 'denied'
      ? smsPermissionStatus
      : 'unknown';

  try {
    const result = await registerSmsDevice({
      userId: req.user!.userId,
      deviceName,
      platform,
      appVersion,
      smsPermissionStatus: validPerm,
    });
    sendSuccess(res, result, 201);
  } catch (err) {
    logger.error('Failed to register SMS device', { userId: req.user!.userId, error: (err as Error).message });
    sendError(res, 'Failed to register device', 500);
  }
});

// ── GET /sms/devices (User JWT only) ──────────────────────────────────────────
router.get('/devices', requireAuth, generalRateLimiter, async (req: Request, res: Response): Promise<void> => {
  const devices = await listUserSmsDevices(req.user!.userId);
  sendSuccess(res, { devices });
});

// ── DELETE /sms/devices/:deviceId (User JWT only) ─────────────────────────────
router.delete('/devices/:deviceId', requireAuth, generalRateLimiter, async (req: Request, res: Response): Promise<void> => {
  const revoked = await revokeSmsDevice(req.user!.userId, req.params.deviceId);
  if (!revoked) {
    sendError(res, 'Device not found', 404, 'DEVICE_NOT_FOUND');
    return;
  }
  sendSuccess(res, { revoked: true, deviceId: req.params.deviceId });
});

// ── POST /sms/settings (User JWT or Device Token) ─────────────────────────────
router.post(
  '/settings',
  requireSmsOrUserAuth,
  generalRateLimiter,
  async (req: Request & { smsAuth?: SmsAuthContext }, res: Response): Promise<void> => {
    const { trackingEnabled, permissionStatus } = req.body as {
      trackingEnabled?: boolean;
      permissionStatus?: SmsPermissionStatus;
    };

    if (trackingEnabled !== undefined && typeof trackingEnabled !== 'boolean') {
      sendError(res, 'trackingEnabled must be a boolean', 400, 'INVALID_SETTING');
      return;
    }
    if (
      permissionStatus !== undefined &&
      !['granted', 'denied', 'unknown'].includes(permissionStatus)
    ) {
      sendError(res, 'permissionStatus must be granted, denied, or unknown', 400, 'INVALID_PERMISSION_STATUS');
      return;
    }

    const status = await updateSmsSettings({
      userId: req.smsAuth!.userId,
      deviceId: req.smsAuth!.deviceId,
      trackingEnabled,
      permissionStatus,
    });
    sendSuccess(res, status);
  }
);

// ── GET /sms/status (User JWT or Device Token) ────────────────────────────────
router.get(
  '/status',
  requireSmsOrUserAuth,
  generalRateLimiter,
  async (req: Request & { smsAuth?: SmsAuthContext }, res: Response): Promise<void> => {
    const status = await getSmsStatus(req.smsAuth!.userId);
    sendSuccess(res, status);
  }
);

// ── POST /sms/upload (Device Token or User JWT) ───────────────────────────────
router.post(
  '/upload',
  requireSmsOrUserAuth,
  gmailSyncRateLimiter,
  async (req: Request & { smsAuth?: SmsAuthContext }, res: Response): Promise<void> => {
    const { messages, useGeminiFallback = false } = req.body as {
      messages?: IncomingSmsMessage[];
      useGeminiFallback?: boolean;
    };

    if (!Array.isArray(messages)) {
      sendError(res, 'messages array is required', 400, 'INVALID_MESSAGES');
      return;
    }
    if (messages.length > 200) {
      sendError(res, 'Maximum 200 messages per upload batch', 400, 'BATCH_TOO_LARGE');
      return;
    }

    for (const msg of messages) {
      if (!msg || typeof msg.sender !== 'string' || typeof msg.body !== 'string') {
        sendError(res, 'Each message must include string sender and body', 400, 'INVALID_MESSAGE_SHAPE');
        return;
      }
      if (msg.body.length > 2000) {
        sendError(res, 'Message body exceeds maximum length (2000 chars)', 400, 'MESSAGE_TOO_LONG');
        return;
      }
    }

    try {
      const result = await ingestSmsBatch({
        userId: req.smsAuth!.userId,
        deviceId: req.smsAuth!.deviceId,
        messages,
        useGeminiFallback: !!useGeminiFallback,
      });
      sendSuccess(res, result);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'SMS_TRACKING_DISABLED') {
        sendError(res, 'SMS tracking is currently disabled for this account.', 403, 'SMS_TRACKING_DISABLED');
        return;
      }
      logger.error('SMS upload failed', { userId: req.smsAuth!.userId, error: (err as Error).message });
      sendError(res, 'Failed to process SMS batch', 500, 'SMS_UPLOAD_FAILED');
    }
  }
);

// ── GET /sms/pending (User JWT only — PWA pulls & imports into IndexedDB) ─────
router.get('/pending', requireAuth, generalRateLimiter, async (req: Request, res: Response): Promise<void> => {
  const data = await getPendingRelayedTransactions(req.user!.userId);
  sendSuccess(res, data);
});

// ── POST /sms/ack (User JWT only — deletes relayed payloads after import) ─────
router.post('/ack', requireAuth, generalRateLimiter, async (req: Request, res: Response): Promise<void> => {
  const { transactionIds, duplicatesPrevented = 0 } = req.body as {
    transactionIds?: string[];
    duplicatesPrevented?: number;
  };

  if (!Array.isArray(transactionIds)) {
    sendError(res, 'transactionIds array is required', 400, 'INVALID_TRANSACTION_IDS');
    return;
  }

  const result = await ackRelayedTransactions({
    userId: req.user!.userId,
    transactionIds: transactionIds.filter((id) => typeof id === 'string'),
    duplicatesPrevented,
  });
  sendSuccess(res, result);
});

// ── GET /sms/history (User JWT only) ──────────────────────────────────────────
router.get('/history', requireAuth, generalRateLimiter, async (req: Request, res: Response): Promise<void> => {
  const history = await getSmsHistory(req.user!.userId);
  sendSuccess(res, history);
});

// ── POST /sms/deduplicate (User JWT only — reusable cross-source merge) ───────
router.post('/deduplicate', requireAuth, generalRateLimiter, (req: Request, res: Response): void => {
  const { incoming = [], existing = [] } = req.body as {
    incoming?: Partial<CanonicalTransaction>[];
    existing?: Partial<CanonicalTransaction>[];
  };

  if (!Array.isArray(incoming) || !Array.isArray(existing)) {
    sendError(res, 'incoming and existing must be arrays', 400, 'INVALID_INPUT');
    return;
  }

  const { valid: validIncoming } = validateBatch(incoming);
  const { valid: validExisting } = validateBatch(existing);
  const result = deduplicateAndMergeBatch(validIncoming, validExisting);

  sendSuccess(res, result);
});

// ── POST /sms/parse-preview (User JWT only — in-browser pasted SMS import) ───
/**
 * Parses user-pasted financial SMS alerts strictly in memory (nothing stored
 * on the server, no device pairing required) so users can test/import bank
 * alerts directly from the web app / PWA when the Android companion app is
 * not installed. Reuses the exact same OTP/promo filter and modular parser.
 */
router.post('/parse-preview', requireAuth, generalRateLimiter, async (req: Request, res: Response): Promise<void> => {
  const { messages, useGeminiFallback = false } = req.body as {
    messages?: IncomingSmsMessage[];
    useGeminiFallback?: boolean;
  };

  if (!Array.isArray(messages) || messages.length === 0) {
    sendError(res, 'messages array is required', 400, 'INVALID_MESSAGES');
    return;
  }
  if (messages.length > 50) {
    sendError(res, 'Maximum 50 pasted messages per request', 400, 'BATCH_TOO_LARGE');
    return;
  }
  for (const msg of messages) {
    if (!msg || typeof msg.sender !== 'string' || typeof msg.body !== 'string') {
      sendError(res, 'Each message must include string sender and body', 400, 'INVALID_MESSAGE_SHAPE');
      return;
    }
    if (msg.body.length > 2000) {
      sendError(res, 'Message body exceeds maximum length (2000 chars)', 400, 'MESSAGE_TOO_LONG');
      return;
    }
  }

  try {
    const summary = await parseSmsBatch(messages, {
      useGeminiFallback: !!useGeminiFallback,
    });
    const { valid: validParsed } = validateBatch(summary.parsed);
    const { valid: validReview } = validateBatch(summary.review);

    sendSuccess(res, {
      transactions: validParsed,
      reviewTransactions: validReview,
      ignoredCount: summary.ignoredCount,
      failedTxnCount: summary.failedTxnCount,
      parseErrors: summary.parseErrors,
    });
  } catch (err) {
    logger.error('SMS parse-preview failed', { userId: req.user!.userId, error: (err as Error).message });
    sendError(res, 'Failed to parse SMS messages', 500, 'SMS_PARSE_FAILED');
  }
});

// ── POST /sms/failures/dismiss (User JWT only) ────────────────────────────────
router.post('/failures/dismiss', requireAuth, generalRateLimiter, async (req: Request, res: Response): Promise<void> => {
  const { failureId } = req.body as { failureId?: string };
  if (!failureId || typeof failureId !== 'string') {
    sendError(res, 'failureId is required', 400, 'MISSING_FAILURE_ID');
    return;
  }
  const ok = await db.dismissSmsParseFailure(req.user!.userId, failureId);
  if (!ok) {
    sendError(res, 'Failure record not found', 404, 'FAILURE_NOT_FOUND');
    return;
  }
  sendSuccess(res, { dismissed: true, failureId });
});

export default router;
