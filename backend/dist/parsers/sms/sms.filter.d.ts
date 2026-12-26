/**
 * Financial SMS Pre-Filter
 * ─────────────────────────────────────────────────────────────────────────
 * Strictly distinguishes legitimate financial transaction alerts from:
 *   • OTPs / verification codes / MPIN / CVV / login alerts
 *   • Promotional / marketing / pre-approved loan / coupon offers
 *   • Personal conversations & non-financial notifications
 *   • Failed / declined transaction attempts (surfaced separately)
 *
 * Never assumes every SMS containing a currency amount is a transaction.
 * ─────────────────────────────────────────────────────────────────────────
 */
import type { SmsFilterResult } from '../../types/sms.types';
/**
 * Filter a single SMS message before parsing.
 * Pure, fast, deterministic — safe to mirror on Android before upload.
 */
export declare function filterFinancialSms(sender: string, body: string): SmsFilterResult;
