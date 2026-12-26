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
declare const router: import("express-serve-static-core").Router;
export default router;
