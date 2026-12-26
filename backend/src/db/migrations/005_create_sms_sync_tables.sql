-- ─────────────────────────────────────────────────────────────
-- Kanakku Account Database Migration: 005_create_sms_sync_tables
-- ─────────────────────────────────────────────────────────────
-- PRIVACY: Stores ONLY device metadata, sync counters, SHA-256 SMS
-- hashes (idempotency), parse-failure headers (no raw body), and
-- EPHEMERAL AES-256-GCM encrypted relay records deleted immediately
-- after the user's PWA acknowledges import into IndexedDB.
-- ─────────────────────────────────────────────────────────────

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
