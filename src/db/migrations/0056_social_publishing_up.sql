-- ============================================================
-- Migration 0056: social publishing MIRROR tables
-- PLAN-social-publishing-2026-06-20
-- ============================================================
--
-- The local SQLite is a status/edit/cancel MIRROR of vendor-queued posts —
-- NOT the delivery source of truth. The vendor queue owns delivery; these
-- tables let the app list, edit, and cancel scheduled posts and surface a
-- derived index of a profile's linked accounts without round-tripping the
-- vendor on every read.
--
--   social_scheduled_posts    — one row per queued/draft post. `vendor_job_id`
--                               links to the vendor's queued item; `status`
--                               mirrors the vendor lifecycle
--                               (draft | scheduled | posted | failed |
--                               cancelled).
--   social_connected_accounts — derived index of linked accounts per profile.
--
-- ADDITIVE + idempotent. Note: this .sql pair is the Drizzle artifact. The
-- verified executed path is `applyMigration0056` in
-- src/db/migrations/runner.ts.
-- ============================================================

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

-- ============================================================
-- Version stamp
-- ============================================================
INSERT OR IGNORE INTO schema_migrations (version) VALUES (56);
