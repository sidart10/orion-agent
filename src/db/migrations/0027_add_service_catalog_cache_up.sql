-- Migration 0027: Service catalog + connection cache tables
-- Composio SQLite cache for stale-while-revalidate pattern

CREATE TABLE IF NOT EXISTS service_catalog (
  slug            TEXT PRIMARY KEY,
  display_name    TEXT NOT NULL,
  description     TEXT,
  iconify_icon    TEXT,
  fallback_icon   TEXT NOT NULL DEFAULT 'lucide:plug',
  category        TEXT NOT NULL DEFAULT 'other',
  auth_type       TEXT NOT NULL DEFAULT 'OAUTH2',
  is_available    INTEGER NOT NULL DEFAULT 1,
  sort_order      INTEGER NOT NULL DEFAULT 100,
  logo_url        TEXT,
  catalog_version INTEGER NOT NULL DEFAULT 1,
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS connection_cache (
  slug            TEXT PRIMARY KEY,
  is_connected    INTEGER NOT NULL DEFAULT 0,
  status          TEXT NOT NULL DEFAULT 'UNKNOWN',
  account_alias   TEXT,
  is_disabled     INTEGER NOT NULL DEFAULT 0,
  fetched_at      TEXT NOT NULL,
  raw_json        TEXT
);

CREATE TABLE IF NOT EXISTS account_cache (
  id              TEXT PRIMARY KEY,
  toolkit         TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'UNKNOWN',
  status_reason   TEXT,
  is_disabled     INTEGER NOT NULL DEFAULT 0,
  account_alias   TEXT,
  composio_created_at TEXT,
  composio_updated_at TEXT,
  fetched_at      TEXT NOT NULL,
  raw_json        TEXT
);

CREATE INDEX IF NOT EXISTS idx_connection_cache_status ON connection_cache(is_connected);
CREATE INDEX IF NOT EXISTS idx_account_cache_toolkit ON account_cache(toolkit);
CREATE INDEX IF NOT EXISTS idx_account_cache_status ON account_cache(status);
CREATE INDEX IF NOT EXISTS idx_service_catalog_category ON service_catalog(category);
CREATE INDEX IF NOT EXISTS idx_service_catalog_available ON service_catalog(is_available);
