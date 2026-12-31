/**
 * Gmail Service
 * ─────────────────────────────────────────────────────────────────────────
 * Responsible for:
 *  • Searching Gmail for financial alert emails with intelligent queries
 *  • Pre-filtering & ranking candidates via lightweight metadata
 *  • Fetching full email content using a rate-limited concurrency queue
 *  • Caching processed message IDs to avoid repeated API calls
 *  • Managing incremental sync and deferred candidate resumption
 *  • Providing quota-safe search and message listing
 *
 * Privacy rules:
 *  • Email body contents are NEVER logged
 *  • Only metadata (messageId, subject, senderDomain) may appear in logs
 *  • No raw email body data is persisted on the server
 * ─────────────────────────────────────────────────────────────────────────
 */

import { google } from 'googleapis';
import { OAuth2Client } from 'google-auth-library';
import { decode as decodeHtmlEntities } from 'html-entities';
import * as cheerio from 'cheerio';

import { logger } from '../utils/logger';
import { config } from '../config';
import { db } from '../db';
import {
  fetchQueue,
  executeWithBackoff,
  isQuotaError,
} from './gmailFetcher.service';
import { parseEmailBatch, groundEmailTransactions } from '../parsers/email.parser';
import { BANK_EMAIL_DOMAINS, emailAddressFromHeader, isBankEmailAddress, isBankTransactionEmail } from '../parsers/bankTransactionEmail';
import { extractBatchWithGemini } from './geminiExtractor.service';
import { deduplicateBatch } from './deduplication.service';
import { validateBatch } from './normalizer.service';
import type { GmailMessage, GmailMessagePayload, ParsedEmail } from '../types/gmail.types';
import type { CanonicalTransaction } from '../types/transaction.types';

// ─── Financial Email Search Query ─────────────────────────────────────────────

/**
 * Positive financial keywords to identify bank, UPI, card, and transfer emails.
 */
const FINANCIAL_SEARCH_KEYWORDS = [
  // Core debit/credit keywords
  '{debited credited "account debited" "account credited"',
  '"amount debited" "amount credited" "has been debited" "has been credited"}',
  // UPI
  '{UPI "upi payment" "upi transfer" "upi credit" "upi debit"',
  '"paid via upi" "received via upi" "sent via upi"}',
  // Card transactions
  '{"card used" "card transaction" "card payment" "card purchase"',
  '"online purchase" "pos transaction" "card debited"}',
  // Bank transfers
  '{NEFT IMPS RTGS "fund transfer" "bank transfer" "transfer successful"}',
  // ATM
  '{"atm withdrawal" "cash withdrawal" "atm cash" "atm transaction"}',
  // Generic financial alerts
  '{"transaction alert" "payment alert" "bank alert" "banking alert"',
  '"money sent" "money received" "payment successful" "payment made"',
  '"transaction successful" "txn alert" "debit alert" "credit alert"}',
].join(' OR ');

/**
 * Negative keywords to immediately exclude non-transaction noise at the Gmail API query level.
 * Prevents marketing offers, security alerts, and OTPs from cluttering candidates.
 */
// Subject only: genuine alerts routinely say "never share your OTP" in the footer,
// so excluding these words anywhere in the message hides real transactions.
const FINANCIAL_EXCLUSIONS = [
  'statement available', 'e-statement', 'account statement', 'special offer',
  'pre-approved', 'apply now', 'credit card offer', 'personal loan', 'congratulations',
  'login alert', 'security alert', 'OTP', 'one time password', 'verification code',
].map((phrase) => `-subject:"${phrase}"`).join(' ');

const BANK_SENDER_QUERY = `{${BANK_EMAIL_DOMAINS.map((domain) => `from:${domain}`).join(' ')}}`;
export const FINANCIAL_SEARCH_QUERY = `${BANK_SENDER_QUERY} (${FINANCIAL_SEARCH_KEYWORDS}) ${FINANCIAL_EXCLUSIONS}`;

function scoreBankCandidate(snippet: string, subject: string, from: string): number {
  if (!isBankEmailAddress(from)) return -20;
  const score = scoreCandidate(snippet, subject, from);
  if (score >= 0) return score;
  // A security footer in the snippet must not hide a completed movement.
  const moved = /\b(?:debited|credited|withdrawn|spent)\b/i.test(`${subject} ${snippet}`);
  const noise = /\b(?:otp|one time password|verification code|statement)\b/i.test(subject);
  return moved && !noise ? 1 : -20;
}

// ─── Candidate Ranking & Pre-filtering ───────────────────────────────────────

/**
 * Score a candidate email based on subject, snippet, and sender domain.
 * Positive score = high probability of transaction.
 * Negative score = non-transaction (OTP, statement, marketing).
 */
export function scoreCandidate(snippet: string, subject = '', from = ''): number {
  const text = `${subject} ${snippet} ${from}`.toLowerCase();

  // Immediate negative disqualifiers
  if (
    text.includes('otp') ||
    text.includes('one time password') ||
    text.includes('verification code') ||
    text.includes('login alert') ||
    text.includes('new login') ||
    text.includes('logged in from') ||
    text.includes('security alert') ||
    text.includes('password reset')
  ) {
    return -20;
  }

  // Statements and promotional marketing
  if (text.includes('statement available') || text.includes('e-statement') || text.includes('monthly statement')) {
    return -10;
  }
  if (
    text.includes('pre-approved') ||
    text.includes('loan offer') ||
    text.includes('credit card offer') ||
    text.includes('apply now') ||
    text.includes('reward points') ||
    text.includes('special offer')
  ) {
    return -8;
  }

  let score = 0;

  // Currency indicators
  if (text.includes('₹') || text.includes('rs.') || text.includes('inr')) {
    score += 5;
  }

  // Core debit/credit actions
  if (text.includes('debited') || text.includes('account debited') || text.includes('amount debited')) score += 10;
  if (text.includes('credited') || text.includes('account credited') || text.includes('amount credited')) score += 10;
  if (text.includes('upi payment') || text.includes('upi credit') || text.includes('paid via upi') || text.includes('received via upi')) score += 10;
  if (text.includes('card used') || text.includes('pos transaction') || text.includes('card debited')) score += 8;
  if (text.includes('neft') || text.includes('imps') || text.includes('rtgs') || text.includes('fund transfer')) score += 8;
  if (text.includes('atm withdrawal') || text.includes('cash withdrawal')) score += 10;
  if (text.includes('transaction successful') || text.includes('txn alert') || text.includes('payment successful')) score += 7;

  return score;
}

// ─── Date Query Utilities ───────────────────────────────────────────────────

/**
 * Convert YYYY-MM-DD startDate and endDate into inclusive Gmail search query syntax.
 *
 * Gmail's 'after:YYYY/MM/DD' is exclusive of that day's start (finds messages sent after midnight).
 * Therefore, to inclusively capture all transactions on startDate, we use (startDate - 1 day).
 *
 * Gmail's 'before:YYYY/MM/DD' is exclusive of that day's end (finds messages sent before midnight).
 * Therefore, to inclusively capture all transactions on endDate, we use (endDate + 1 day).
 *
 * For single-day searches (startDate === endDate === '2026-09-01'), this generates:
 * after:2026/08/31 before:2026/09/02
 */
export function buildGmailDateQuery(startDate: string, endDate: string): {
  afterDate: string;
  beforeDate: string;
  queryFragment: string;
} {
  let start = new Date(startDate.substring(0, 10));
  let end = new Date(endDate.substring(0, 10));

  // If startDate > endDate, swap them gracefully
  if (start.getTime() > end.getTime()) {
    const temp = start;
    start = end;
    end = temp;
  }

  // Subtract 1 day from start date for inclusive after:
  const dayBefore = new Date(start.getTime() - 24 * 60 * 60 * 1000);
  const afterDate = dayBefore.toISOString().substring(0, 10).replace(/-/g, '/');

  // Add 1 day to end date for inclusive before:
  const dayAfter = new Date(end.getTime() + 24 * 60 * 60 * 1000);
  const beforeDate = dayAfter.toISOString().substring(0, 10).replace(/-/g, '/');

  return {
    afterDate,
    beforeDate,
    queryFragment: `after:${afterDate} before:${beforeDate}`,
  };
}

// ─── Gmail API Wrapper ────────────────────────────────────────────────────────

function createGmailClient(auth: OAuth2Client) {
  return google.gmail({ version: 'v1', auth });
}

// ─── Search & Fetch Pipeline ──────────────────────────────────────────────────

export interface FetchEmailsOptions {
  userId?: string;
  since?: string;
  startDate?: string;
  endDate?: string;
  maxResults?: number;
  historyId?: string;
  fetchBudget?: number;
  forceFullScan?: boolean;
  lookbackDays?: number;
  /** Gmail IDs the client has already handled and saved. */
  knownMessageIds?: string[];
}

export interface FetchEmailsResult {
  messages: GmailMessage[];
  nextHistoryId: string | null;
  messagesFound: number;
  messagesFetched: number;
  messagesDeferred: number;
  quotaExceeded: boolean;
  errorType?: string;
  syncStatus: 'completed' | 'partial' | 'quota_exceeded';
  syncMessage?: string;
  /** IDs read in this call; the client remembers them once its save succeeds. */
  handledMessageIds?: string[];
}

/**
 * Fetch financial emails with rate-limiting, message caching, candidate ranking,
 * and deferred message cursor support.
 */
export async function fetchFinancialEmails(
  auth: OAuth2Client,
  options: FetchEmailsOptions = {}
): Promise<FetchEmailsResult> {
  const gmail = createGmailClient(auth);
  const userId = options.userId || 'anonymous';
  const fetchBudget = options.fetchBudget ?? config.gmail.maxMessageFetches;
  const maxDiscoveryLimit = Math.min(options.maxResults ?? config.gmail.maxEmailsPerSync, 500);

  // 1. Retrieve existing sync state for user (if available)
  const existingSyncState = await db.getGmailSyncState(userId);

  // 2. Build intelligent date query
  let query = FINANCIAL_SEARCH_QUERY;
  let queryDateUsed: string | null = null;

  if (options.startDate && options.endDate) {
    // A. Explicit date-range query
    const { afterDate, beforeDate, queryFragment } = buildGmailDateQuery(options.startDate, options.endDate);
    query += ` ${queryFragment}`;
    queryDateUsed = `${afterDate} to ${beforeDate}`;
  } else if (options.since) {
    // B. Explicit "since" query: ensure day is inclusive
    const sinceDate = new Date(options.since.substring(0, 10));
    const dayBefore = new Date(sinceDate.getTime() - 24 * 60 * 60 * 1000);
    const dateStr = dayBefore.toISOString().substring(0, 10).replace(/-/g, '/');
    query += ` after:${dateStr}`;
    queryDateUsed = dateStr;
  } else if (
    !options.forceFullScan &&
    existingSyncState?.last_successful_message_date
  ) {
    // C. Incremental sync from last successfully synced message date (with 2-day safety overlap buffer)
    const lastMsgDate = new Date(existingSyncState.last_successful_message_date.substring(0, 10));
    const boundary = new Date(lastMsgDate.getTime() - 2 * 24 * 60 * 60 * 1000);

    // Bound by maximum lookback window so we never search older than lookbackDays (e.g. 30 days)
    const lookbackLimit = new Date();
    lookbackLimit.setDate(lookbackLimit.getDate() - (options.lookbackDays ?? config.gmail.initialLookbackDays));

    const effectiveDate = boundary > lookbackLimit ? boundary : lookbackLimit;
    const dateStr = effectiveDate.toISOString().substring(0, 10).replace(/-/g, '/');
    query += ` after:${dateStr}`;
    queryDateUsed = dateStr;
  } else {
    // D. Initial sync / Full historical sync: strictly use lookbackDays (default 30 days)
    const lookbackDays = options.lookbackDays ?? config.gmail.initialLookbackDays;
    const lookback = new Date();
    lookback.setDate(lookback.getDate() - lookbackDays);
    const dateStr = lookback.toISOString().substring(0, 10).replace(/-/g, '/');
    query += ` after:${dateStr}`;
    queryDateUsed = dateStr;
  }

  // 3. Check for deferred candidates from a previous partial/quota-exceeded sync
  let deferredFromPrior: string[] = [];
  if (existingSyncState?.deferred_message_ids) {
    try {
      const parsed = JSON.parse(existingSyncState.deferred_message_ids);
      if (Array.isArray(parsed)) {
        deferredFromPrior = parsed;
      }
    } catch {
      deferredFromPrior = [];
    }
  }

  // 4. Candidate Discovery via Gmail search
  const discoveredMessageIds: string[] = [];
  let pageToken: string | undefined;

  logger.info('GMAIL SYNC START', {
    userId,
    queryDate: queryDateUsed,
    lookbackDays: config.gmail.initialLookbackDays,
    fetchBudget,
    priorDeferred: deferredFromPrior.length,
    concurrency: config.gmail.fetchConcurrency,
  });

  try {
    do {
      const listResponse = await executeWithBackoff(
        () =>
          gmail.users.messages.list({
            userId: 'me',
            q: query,
            maxResults: Math.min(maxDiscoveryLimit - discoveredMessageIds.length, 100),
            pageToken,
          }),
        { label: 'Gmail messages.list' }
      );

      const msgs = listResponse.data.messages ?? [];
      discoveredMessageIds.push(...msgs.map((m) => m.id!).filter(Boolean));
      pageToken = listResponse.data.nextPageToken ?? undefined;
    } while (pageToken && discoveredMessageIds.length < maxDiscoveryLimit);
  } catch (err: unknown) {
    if (isQuotaError(err)) {
      logger.warn('Gmail search encountered quota limit during message discovery');
      return {
        messages: [],
        nextHistoryId: null,
        messagesFound: deferredFromPrior.length,
        messagesFetched: 0,
        messagesDeferred: deferredFromPrior.length,
        quotaExceeded: true,
        errorType: 'GMAIL_QUOTA_EXCEEDED',
        syncStatus: 'quota_exceeded',
        syncMessage: 'Google temporarily limited Gmail search requests. Please wait a few moments before syncing again.',
      };
    }
    throw err;
  }

  // Combine discovered messages with previously deferred messages (preserving order, deduplicating IDs)
  const combinedIds = Array.from(new Set([...deferredFromPrior, ...discoveredMessageIds]));
  const totalFound = combinedIds.length;

  if (totalFound === 0) {
    logger.info('GMAIL SYNC COMPLETE: no candidate messages found');
    const profileResponse = await gmail.users.getProfile({ userId: 'me' }).catch(() => null);
    const nextHistoryId = profileResponse?.data.historyId ?? null;
    return {
      messages: [],
      nextHistoryId,
      messagesFound: 0,
      messagesFetched: 0,
      messagesDeferred: 0,
      quotaExceeded: false,
      syncStatus: 'completed',
    };
  }

  // 5. Skip only what the client says it has saved. A server-side cache would hide
  // emails whose result never reached the ledger (lost response, failed save, parser miss).
  const alreadyProcessed = new Set(options.knownMessageIds ?? []);
  const unprocessedIds = combinedIds.filter((id) => !alreadyProcessed.has(id));

  logger.info('GMAIL DISCOVERY CANDIDATES', {
    totalFound,
    alreadyProcessed: alreadyProcessed.size,
    unprocessedCount: unprocessedIds.length,
  });

  if (unprocessedIds.length === 0) {
    logger.info('GMAIL SYNC COMPLETE: all candidates already processed');
    const profileResponse = await gmail.users.getProfile({ userId: 'me' }).catch(() => null);
    const nextHistoryId = profileResponse?.data.historyId ?? null;

    await db.upsertGmailSyncState({
      user_id: userId,
      last_sync_completed_at: new Date().toISOString(),
      messages_found: totalFound,
      messages_processed: 0,
      messages_deferred: 0,
      deferred_message_ids: '[]',
      status: 'completed',
    });

    return {
      messages: [],
      nextHistoryId,
      messagesFound: totalFound,
      messagesFetched: 0,
      messagesDeferred: 0,
      quotaExceeded: false,
      syncStatus: 'completed',
    };
  }

  // 6. CANDIDATE METADATA & RANKING
  // Inspect metadata for a candidate slice (up to 30 items) to rank highest-probability transactions
  const inspectionSlice = unprocessedIds.slice(0, Math.min(unprocessedIds.length, Math.max(fetchBudget * 2, 30)));
  const remainingUninspected = unprocessedIds.slice(inspectionSlice.length);

  interface ScoredCandidate {
    id: string;
    score: number;
    subject: string;
    snippet: string;
  }

  const { results: scoredCandidates, quotaExceeded: metadataQuotaHit } = await fetchQueue<string, ScoredCandidate>(
    inspectionSlice,
    async (id) => {
      const resp = await gmail.users.messages.get({
        userId: 'me',
        id,
        format: 'metadata',
        metadataHeaders: ['From', 'Subject', 'Date'],
      });

      const headers = resp.data.payload?.headers || [];
      const getHeader = (name: string) =>
        headers.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value || '';

      const subject = getHeader('Subject');
      const from = getHeader('From');
      const snippet = resp.data.snippet || '';
      const score = scoreBankCandidate(snippet, subject, from);

      return { id, score, subject, snippet };
    },
    {
      concurrency: config.gmail.fetchConcurrency,
      delayMs: config.gmail.fetchDelayMs,
      label: 'Gmail metadata ranking',
    }
  );

  // Mark immediate non-transaction noise as 'skipped' so we never re-fetch them
  const toSkip = scoredCandidates.filter((c) => c.score <= -10);
  if (toSkip.length > 0) {
    const skipRecords = toSkip.map((c) => ({
      id: `gpm_${userId}_${c.id}`,
      user_id: userId,
      gmail_message_id: c.id,
      processed_at: new Date().toISOString(),
      status: 'skipped' as const,
      transaction_id: null,
    }));
    await db.recordProcessedMessages(skipRecords);
    logger.info(`Skipped ${toSkip.length} non-transaction emails (OTPs, statements, alerts)`);
  }

  // Sort candidate messages: highest score first
  const viableCandidates = scoredCandidates.filter((c) => c.score > -10);
  viableCandidates.sort((a, b) => b.score - a.score);

  // Selected candidate IDs for full body fetch up to fetchBudget
  const selectedForFetch = viableCandidates.slice(0, fetchBudget).map((c) => c.id);
  const deferredViable = viableCandidates.slice(fetchBudget).map((c) => c.id);
  const allDeferred = [...deferredViable, ...remainingUninspected];

  // 7. CONTROLLED FULL MESSAGE FETCH
  const fetchedMessages: GmailMessage[] = [];
  let fullFetchQuotaExceeded = metadataQuotaHit;

  if (selectedForFetch.length > 0 && !fullFetchQuotaExceeded) {
    const queueResult = await fetchQueue<string, GmailMessage>(
      selectedForFetch,
      async (id) => {
        const resp = await gmail.users.messages.get({
          userId: 'me',
          id,
          format: 'full',
        });
        return resp.data as GmailMessage;
      },
      {
        concurrency: config.gmail.fetchConcurrency,
        delayMs: config.gmail.fetchDelayMs,
        maxBudget: fetchBudget,
        label: 'Gmail full message fetch',
      }
    );

    fetchedMessages.push(...queueResult.results);
    fullFetchQuotaExceeded = queueResult.quotaExceeded;

    // Any items from selectedForFetch that failed or were not fetched are deferred
    if (queueResult.deferredItems.length > 0) {
      allDeferred.unshift(...queueResult.deferredItems);
    }
  }

  // Record successfully fetched messages in processed cache
  if (fetchedMessages.length > 0) {
    const processedRecords = fetchedMessages.map((msg) => ({
      id: `gpm_${userId}_${msg.id}`,
      user_id: userId,
      gmail_message_id: msg.id!,
      processed_at: new Date().toISOString(),
      status: 'processed' as const,
      transaction_id: null,
    }));
    await db.recordProcessedMessages(processedRecords);
  }

  // Find latest message date among fetched messages if any
  let latestMsgDate: string | null = existingSyncState?.last_successful_message_date ?? null;
  for (const m of fetchedMessages) {
    const internalDate = m.internalDate ? new Date(parseInt(m.internalDate, 10)).toISOString() : null;
    if (internalDate && (!latestMsgDate || internalDate > latestMsgDate)) {
      latestMsgDate = internalDate;
    }
  }

  // 8. Update sync state
  const syncStatus: 'completed' | 'partial' | 'quota_exceeded' = fullFetchQuotaExceeded
    ? fetchedMessages.length > 0 ? 'partial' : 'quota_exceeded'
    : allDeferred.length > 0 ? 'partial' : 'completed';

  const profileResponse = await gmail.users.getProfile({ userId: 'me' }).catch(() => null);
  const nextHistoryId = profileResponse?.data.historyId ?? null;

  await db.upsertGmailSyncState({
    user_id: userId,
    last_sync_completed_at: new Date().toISOString(),
    last_successful_message_date: latestMsgDate,
    history_id: nextHistoryId,
    messages_found: totalFound,
    messages_processed: fetchedMessages.length,
    messages_deferred: allDeferred.length,
    deferred_message_ids: JSON.stringify(allDeferred),
    status: syncStatus,
  });

  // 9. AGGREGATE LOGGING
  logger.info('GMAIL FETCH SUMMARY', {
    totalCandidates: totalFound,
    processed: fetchedMessages.length,
    deferred: allDeferred.length,
    quotaHit: fullFetchQuotaExceeded,
    syncStatus,
  });

  let syncMessage: string | undefined;
  if (fullFetchQuotaExceeded) {
    syncMessage = `Gmail found ${totalFound} candidate emails. Due to Google API rate limits, ${fetchedMessages.length} were processed and ${allDeferred.length} remain pending for the next sync.`;
  } else if (syncStatus === 'partial') {
    syncMessage = `Gmail found ${totalFound} candidate emails. Processed ${fetchedMessages.length} within the sync batch; ${allDeferred.length} deferred for subsequent sync.`;
  }

  return {
    messages: fetchedMessages,
    nextHistoryId,
    messagesFound: totalFound,
    messagesFetched: fetchedMessages.length,
    messagesDeferred: allDeferred.length,
    handledMessageIds: [...toSkip.map((c) => c.id), ...fetchedMessages.map((m) => m.id!)],
    quotaExceeded: fullFetchQuotaExceeded,
    errorType: fullFetchQuotaExceeded ? 'GMAIL_QUOTA_EXCEEDED' : undefined,
    syncStatus,
    syncMessage,
  };
}

// ─── Email Parsing ────────────────────────────────────────────────────────────

/**
 * Convert a raw GmailMessage into a structured ParsedEmail.
 * Extracts headers, decodes MIME parts, and strips HTML.
 */
export function parseGmailMessage(message: GmailMessage): ParsedEmail {
  const headers = message.payload?.headers ?? [];

  const getHeader = (name: string): string =>
    headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? '';

  const subject = getHeader('Subject');
  const from = getHeader('From');
  const dateStr = getHeader('Date');

  // Extract sender email and domain
  const senderEmail = emailAddressFromHeader(from);
  const senderDomain = senderEmail.split('@')[1] ?? '';

  // Parse date
  const date = dateStr ? new Date(dateStr).toISOString() : new Date().toISOString();

  // Extract MIME parts
  const { textBody, htmlBody } = extractMimeParts(message.payload);
  const htmlAsText = htmlToText(htmlBody);

  // Best-effort combined body (text preferred, HTML-as-text fallback)
  const combinedBody = textBody.trim() || htmlAsText.trim();

  return {
    messageId: message.id ?? '',
    threadId: message.threadId ?? '',
    subject,
    from,
    senderEmail,
    senderDomain,
    date,
    textBody,
    htmlBody,
    htmlAsText,
    combinedBody,
  };
}

/**
 * Recursively extract text/plain and text/html parts from a MIME payload.
 */
function extractMimeParts(
  payload?: GmailMessagePayload
): { textBody: string; htmlBody: string } {
  if (!payload) return { textBody: '', htmlBody: '' };

  let textBody = '';
  let htmlBody = '';

  if (payload.mimeType === 'text/plain' && payload.body?.data) {
    textBody = decodeBase64Url(payload.body.data);
  } else if (payload.mimeType === 'text/html' && payload.body?.data) {
    htmlBody = decodeBase64Url(payload.body.data);
  }

  for (const part of payload.parts ?? []) {
    const { textBody: t, htmlBody: h } = extractMimeParts(part);
    textBody += t;
    htmlBody += h;
  }

  return { textBody, htmlBody };
}

function decodeBase64Url(data: string): string {
  const base64 = data.replace(/-/g, '+').replace(/_/g, '/');
  return Buffer.from(base64, 'base64').toString('utf8');
}

/**
 * Convert HTML email body to plain text.
 */
function htmlToText(html: string): string {
  if (!html) return '';

  const $ = cheerio.load(html);

  // Remove non-content elements
  $('style, script, head, meta, link').remove();

  // Replace block elements with newlines
  $('br, p, div, tr, li, h1, h2, h3, h4, h5, h6').each((_, el) => {
    $(el).prepend('\n');
  });

  const text = $.root().text();
  return decodeHtmlEntities(text)
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ─── Safe Metadata Retrieval (Quota-Safe) ────────────────────────────────────

export interface SafeMessageSummary {
  id: string;
  threadId: string;
  from: string;
  subject: string;
  receivedAt: string | null;
  snippet: string;
}

async function listMessageIds(
  auth: OAuth2Client,
  query: string,
  maxResults: number
): Promise<string[]> {
  const gmail = createGmailClient(auth);
  const capped = Math.min(Math.max(maxResults, 1), 25);

  const response = await executeWithBackoff(
    () =>
      gmail.users.messages.list({
        userId: 'me',
        q: query || undefined,
        maxResults: capped,
      }),
    { label: 'listMessageIds' }
  );

  return (response.data.messages || [])
    .map((m) => m.id)
    .filter((id): id is string => !!id);
}

async function fetchSafeMetadata(auth: OAuth2Client, messageId: string): Promise<SafeMessageSummary | null> {
  const gmail = createGmailClient(auth);

  const { data } = await executeWithBackoff(
    () =>
      gmail.users.messages.get({
        userId: 'me',
        id: messageId,
        format: 'metadata',
        metadataHeaders: ['From', 'Subject', 'Date'],
      }),
    { label: `fetchSafeMetadata (${messageId})` }
  );

  if (!data.id) return null;

  const headers = data.payload?.headers || [];
  const getHeader = (name: string) =>
    headers.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value || '';

  return {
    id: data.id,
    threadId: data.threadId || '',
    from: getHeader('From'),
    subject: getHeader('Subject') || '(no subject)',
    receivedAt: getHeader('Date') || null,
    snippet: data.snippet || '',
  };
}

/**
 * Retrieve recent messages' safe metadata with concurrency control.
 */
export async function listRecentMessages(
  auth: OAuth2Client,
  maxResults = 10
): Promise<SafeMessageSummary[]> {
  const ids = await listMessageIds(auth, '', maxResults);
  const queueResult = await fetchQueue<string, SafeMessageSummary>(
    ids,
    async (id) => fetchSafeMetadata(auth, id),
    {
      concurrency: config.gmail.fetchConcurrency,
      delayMs: config.gmail.fetchDelayMs,
      label: 'listRecentMessages',
    }
  );
  return queueResult.results;
}

/**
 * Search Gmail with a caller-supplied query, returning safe metadata with concurrency control.
 */
export async function searchMessages(
  auth: OAuth2Client,
  query: string,
  maxResults = 10
): Promise<SafeMessageSummary[]> {
  const ids = await listMessageIds(auth, query, maxResults);
  const queueResult = await fetchQueue<string, SafeMessageSummary>(
    ids,
    async (id) => fetchSafeMetadata(auth, id),
    {
      concurrency: config.gmail.fetchConcurrency,
      delayMs: config.gmail.fetchDelayMs,
      label: 'searchMessages',
    }
  );
  return queueResult.results;
}

// ─── AI-Controlled Date Range Transaction Extraction ─────────────────────────

export interface SearchTransactionsByDateOptions {
  userId: string;
  startDate: string; // YYYY-MM-DD
  endDate: string;   // YYYY-MM-DD
  query?: string;    // e.g. "Swiggy"
  fetchBudget?: number;
  existingTransactions?: CanonicalTransaction[];
  useGemini?: boolean;
  deferMatching?: boolean;
  knownMessageIds?: string[];
}

export interface SearchTransactionsByDateResult {
  handledMessageIds?: string[];
  status: 'SUCCESS' | 'NO_MATCHES' | 'QUOTA_EXCEEDED' | 'GMAIL_AUTH_REQUIRED' | 'FAILED';
  transactions: CanonicalTransaction[];
  count: number;
  totalAmount: number; // in Rupees
  startDate: string;
  endDate: string;
  emailsFound: number;
  emailsFetched: number;
  messagesFound?: number;
  messagesFetched?: number;
  messagesDeferred?: number;
  duplicatesSkipped?: number;
  parseFailures?: number;
  needsReview?: number;
  extractionMethod?: string;
  syncedAt?: string;
  syncMessage: string;
}

/**
 * Search Gmail for transactions in a specific date range, using the existing
 * rate-limited fetch, ranking, extraction, validation, and deduplication pipeline.
 */
export async function searchGmailTransactionsByDate(
  auth: OAuth2Client,
  options: SearchTransactionsByDateOptions
): Promise<SearchTransactionsByDateResult> {
  const {
    userId,
    startDate,
    endDate,
    query: userQuery,
    fetchBudget = config.gmail.maxMessageFetches,
    existingTransactions = [],
    useGemini = false,
    deferMatching = false,
  } = options;

  // Validate dates
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) {
    return {
      status: 'FAILED',
      transactions: [],
      count: 0,
      totalAmount: 0,
      startDate,
      endDate,
      emailsFound: 0,
      emailsFetched: 0,
      messagesFound: 0,
      messagesFetched: 0,
      messagesDeferred: 0,
      duplicatesSkipped: 0,
      parseFailures: 0,
      needsReview: 0,
      syncedAt: new Date().toISOString(),
      syncMessage: 'Invalid date format. Dates must be YYYY-MM-DD.',
    };
  }

  // 1. Build inclusive date query
  const { queryFragment } = buildGmailDateQuery(startDate, endDate);
  let searchQuery = `(${FINANCIAL_SEARCH_QUERY}) ${queryFragment}`;
  if (userQuery && userQuery.trim()) {
    searchQuery += ` (${userQuery.trim()})`;
  }

  logger.info('GMAIL DATE-RANGE SEARCH START', {
    userId,
    startDate,
    endDate,
    userQuery,
    searchQueryPreview: searchQuery.substring(0, 100),
  });

  const gmail = createGmailClient(auth);
  let candidateIds: string[] = [];

  // 2. Discover candidates
  try {
    const listResp = await executeWithBackoff(
      () =>
        gmail.users.messages.list({
          userId: 'me',
          q: searchQuery,
          maxResults: 500,
        }),
      { label: `searchTransactionsByDate:list (${startDate} to ${endDate})` }
    );
    candidateIds = (listResp.data.messages || []).map((m) => m.id!).filter(Boolean);
  } catch (err: unknown) {
    if (isQuotaError(err)) {
      return {
        status: 'QUOTA_EXCEEDED',
        transactions: [],
        count: 0,
        totalAmount: 0,
        startDate,
        endDate,
        emailsFound: 0,
        emailsFetched: 0,
        messagesFound: 0,
        messagesFetched: 0,
        messagesDeferred: 0,
        duplicatesSkipped: 0,
        parseFailures: 0,
        needsReview: 0,
        syncedAt: new Date().toISOString(),
        syncMessage: 'Google temporarily limited Gmail requests. Some emails are pending and can be processed during the next sync.',
      };
    }
    throw err;
  }

  logger.info(`Found ${candidateIds.length} candidate emails for date range ${startDate} to ${endDate}`);

  if (candidateIds.length === 0) {
    return {
      status: 'NO_MATCHES',
      transactions: [],
      count: 0,
      totalAmount: 0,
      startDate,
      endDate,
      emailsFound: 0,
      emailsFetched: 0,
      messagesFound: 0,
      messagesFetched: 0,
      messagesDeferred: 0,
      duplicatesSkipped: 0,
      parseFailures: 0,
      needsReview: 0,
      syncedAt: new Date().toISOString(),
      syncMessage: `I checked your Gmail for ${startDate} to ${endDate} and found no matching financial emails.`,
    };
  }

  // Unread emails go first, so repeat searches work through a large range.
  const known = new Set(options.knownMessageIds ?? []);
  const seen = (id: string) => Number(known.has(id));
  candidateIds.sort((a, b) => seen(a) - seen(b));

  // 3. Score & rank candidates
  interface ScoredItem {
    id: string;
    score: number;
  }

  const { results: scoredCandidates } = await fetchQueue<string, ScoredItem>(
    candidateIds.slice(0, Math.min(candidateIds.length, 30)),
    async (id) => {
      const resp = await gmail.users.messages.get({
        userId: 'me',
        id,
        format: 'metadata',
        metadataHeaders: ['From', 'Subject', 'Date'],
      });
      const headers = resp.data.payload?.headers || [];
      const getH = (name: string) => headers.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value || '';
      const score = scoreBankCandidate(resp.data.snippet || '', getH('Subject'), getH('From'));
      return { id, score };
    },
    {
      concurrency: config.gmail.fetchConcurrency,
      delayMs: config.gmail.fetchDelayMs,
      label: 'dateRange:metadataRanking',
    }
  );

  // Disqualify noise (OTPs/statements) and sort by score
  const viable = scoredCandidates.filter((c) => c.score > -10);
  viable.sort((a, b) => seen(a.id) - seen(b.id) || b.score - a.score);

  const selectedIds = viable.slice(0, fetchBudget).map((c) => c.id);
  const noiseIds = scoredCandidates.filter((c) => c.score <= -10).map((c) => c.id);
  const accountedFor = new Set([...known, ...selectedIds, ...noiseIds]);
  const messagesDeferred = candidateIds.filter((id) => !accountedFor.has(id)).length;

  // 4. Fetch full messages with rate-limiting
  const fetchedMessages: GmailMessage[] = [];
  let quotaHitDuringFetch = false;

  if (selectedIds.length > 0) {
    const queueRes = await fetchQueue<string, GmailMessage>(
      selectedIds,
      async (id) => {
        const resp = await gmail.users.messages.get({
          userId: 'me',
          id,
          format: 'full',
        });
        return resp.data as GmailMessage;
      },
      {
        concurrency: config.gmail.fetchConcurrency,
        delayMs: config.gmail.fetchDelayMs,
        maxBudget: fetchBudget,
        label: 'dateRange:fullFetch',
      }
    );
    fetchedMessages.push(...queueRes.results);
    quotaHitDuringFetch = queueRes.quotaExceeded;
  }

  if (fetchedMessages.length === 0 && quotaHitDuringFetch) {
    return {
      status: 'QUOTA_EXCEEDED',
      transactions: [],
      count: 0,
      totalAmount: 0,
      startDate,
      endDate,
      emailsFound: candidateIds.length,
      emailsFetched: 0,
      messagesFound: candidateIds.length,
      messagesFetched: 0,
      messagesDeferred: candidateIds.length,
      duplicatesSkipped: 0,
      parseFailures: 0,
      needsReview: 0,
      syncedAt: new Date().toISOString(),
      syncMessage: 'Google temporarily limited Gmail requests. Some emails are pending and can be processed during the next sync.',
    };
  }

  // 5. Parse MIME messages and keep only bank transaction alerts.
  const structuredEmails = fetchedMessages.map((m) => {
    try {
      return parseGmailMessage(m);
    } catch {
      return null;
    }
  }).filter((e): e is NonNullable<typeof e> => e !== null);
  const parsedEmails = structuredEmails.filter(isBankTransactionEmail);

  // 6. Extract transactions (Gemini with regex fallback)
  let extractedTransactions: CanonicalTransaction[] = [];
  let parseFailures = 0;
  let needsReview = 0;
  let extractionMethod = 'regex';

  if (useGemini) {
    const geminiRes = await extractBatchWithGemini(parsedEmails);
    if (geminiRes.geminiUsed) {
      extractionMethod = 'gemini';
      extractedTransactions = [...geminiRes.processed, ...geminiRes.needsReview];
      needsReview = geminiRes.needsReview.length;
      if (geminiRes.errors.length > 0) {
        const errIds = new Set(geminiRes.errors.map((e) => e.gmailMessageId));
        const errEmails = parsedEmails.filter((e) => errIds.has(e.messageId));
        const { parsed: fallbackParsed, failures: fallbackFailures } = parseEmailBatch(errEmails);
        extractedTransactions.push(...fallbackParsed);
        parseFailures = fallbackFailures.length;
        if (geminiRes.processed.length > 0) extractionMethod = 'gemini+regex';
      }
    } else {
      const { parsed, failures } = parseEmailBatch(parsedEmails);
      extractedTransactions = parsed;
      parseFailures = failures.length;
    }
  } else {
    const { parsed, failures } = parseEmailBatch(parsedEmails);
    extractedTransactions = parsed;
    parseFailures = failures.length;
  }
  parseFailures += (fetchedMessages.length - structuredEmails.length);

  // 7. Validate and deduplicate
  const { valid } = validateBatch(groundEmailTransactions(extractedTransactions, parsedEmails));
  needsReview = 0;
  const { unique, duplicatesSkipped } = deferMatching
    ? { unique: valid, duplicatesSkipped: 0 }
    : deduplicateBatch(valid, existingTransactions);

  // Filter to transactions strictly within requested date range
  const matchedTransactions = unique.filter((t) => {
    const txDate = t.date.substring(0, 10);
    return txDate >= startDate && txDate <= endDate;
  });

  // Calculate total amount in Rupees (t.amount is in paise)
  const totalAmount = matchedTransactions.reduce((sum, t) => sum + (t.amount / 100), 0);

  // Record processed message IDs in cache
  if (fetchedMessages.length > 0) {
    const processedRecords = fetchedMessages.map((m) => ({
      id: `gpm_${userId}_${m.id}`,
      user_id: userId,
      gmail_message_id: m.id!,
      processed_at: new Date().toISOString(),
      status: 'processed' as const,
      transaction_id: null,
    }));
    await db.recordProcessedMessages(processedRecords);
  }

  logger.info('GMAIL DATE-RANGE SEARCH COMPLETE', {
    startDate,
    endDate,
    emailsFound: candidateIds.length,
    emailsFetched: fetchedMessages.length,
    transactionsExtracted: matchedTransactions.length,
    totalAmount,
    quotaHit: quotaHitDuringFetch,
  });

  return {
    status: matchedTransactions.length > 0 ? 'SUCCESS' : 'NO_MATCHES',
    transactions: matchedTransactions,
    count: matchedTransactions.length,
    totalAmount,
    startDate,
    endDate,
    emailsFound: candidateIds.length,
    emailsFetched: fetchedMessages.length,
    messagesFound: candidateIds.length,
    messagesFetched: fetchedMessages.length,
    messagesDeferred,
    handledMessageIds: [...noiseIds, ...fetchedMessages.map((m) => m.id!)],
    duplicatesSkipped,
    parseFailures,
    needsReview,
    extractionMethod,
    syncedAt: new Date().toISOString(),
    syncMessage: matchedTransactions.length > 0
      ? `Found ${matchedTransactions.length} transaction${matchedTransactions.length !== 1 ? 's' : ''} between ${startDate} and ${endDate}.`
      : `Checked Gmail for ${startDate} to ${endDate} but found no matching transactions.`,
  };
}

