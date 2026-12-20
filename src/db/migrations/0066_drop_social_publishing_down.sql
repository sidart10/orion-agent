-- ============================================================
-- Migration 0066 DOWN: recreate the social publishing MIRROR tables
-- ============================================================
--
-- Reverses 0066_drop_social_publishing_up.sql by recreating the (empty)
-- tables and indexes exactly as 0056_social_publishing_up.sql defined them.
-- Rows dropped by the UP are not restored (there were none in practice).
-- Removes the version stamp first so an interrupted downgrade cannot claim
-- 0066 while the tables are back.
-- ============================================================

DELETE FROM schema_migrations WHERE version = 66;

CREATE TABLE IF NOT EXISTS social_scheduled_posts (
    id            TEXT PRIMARY KEY,
    platforms     TEXT NOT NULL DEFAULT '[]',
    content       TEXT NOT NULL DEFAULT '',
    scheduled_at  TEXT,
    vendor_job_id TEXT,
    status        TEXT NOT NULL DEFAULT 'draft',
    provider_slug TEXT,
    firebase_uid  TEXT,
    created_at    TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_social_posts_status
    ON social_scheduled_posts(status);
CREATE INDEX IF NOT EXISTS idx_social_posts_scheduled
    ON social_scheduled_posts(scheduled_at);
CREATE INDEX IF NOT EXISTS idx_social_posts_uid
    ON social_scheduled_posts(firebase_uid);
CREATE INDEX IF NOT EXISTS idx_social_posts_vendor_job
    ON social_scheduled_posts(vendor_job_id);

CREATE TABLE IF NOT EXISTS social_connected_accounts (
    id              TEXT PRIMARY KEY,
    platform        TEXT NOT NULL,
    account_handle  TEXT,
    vendor_username TEXT,
    firebase_uid    TEXT,
    connected_at    TEXT NOT NULL DEFAULT (datetime('now')),
    status          TEXT NOT NULL DEFAULT 'connected'
);

CREATE INDEX IF NOT EXISTS idx_social_accounts_platform
    ON social_connected_accounts(platform);
CREATE INDEX IF NOT EXISTS idx_social_accounts_uid
    ON social_connected_accounts(firebase_uid);
