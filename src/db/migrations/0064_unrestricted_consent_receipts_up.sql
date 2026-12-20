-- Migration 0064: Unrestricted-mode consent receipts (#587 Phase B, D3).
-- A requested `unrestricted` access mode is honoured by Rust ONLY when a row
-- for the CURRENT consent contract version exists for the signed-in identity
-- on this exact profile database (0063 orion_database_identity.instance_id).
-- Rust also creates this table defensively in DbState::ensure_required_tables
-- so the gate works before the TS runner has run; both are IF NOT EXISTS.

CREATE TABLE IF NOT EXISTS unrestricted_consent_receipts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  consent_version INTEGER NOT NULL CHECK (consent_version > 0),
  user_identity TEXT NOT NULL CHECK (length(user_identity) > 0),
  profile_instance_id TEXT NOT NULL CHECK (length(profile_instance_id) = 64),
  copy_digest TEXT NOT NULL CHECK (length(copy_digest) > 0),
  acknowledged_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(consent_version, user_identity, profile_instance_id)
);

CREATE INDEX IF NOT EXISTS idx_unrestricted_consent_lookup
  ON unrestricted_consent_receipts(user_identity, profile_instance_id, consent_version);

INSERT OR IGNORE INTO schema_migrations (version) VALUES (64);
