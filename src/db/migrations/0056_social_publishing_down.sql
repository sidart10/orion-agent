-- ============================================================
-- Migration 0056 DOWN: reverse the social publishing MIRROR tables
-- PLAN-social-publishing-2026-06-20
-- ============================================================
--
-- Reverses 0056_social_publishing_up.sql. Drops both mirror tables and removes
-- the version stamp. Safe to drop: these tables are a status/edit/cancel MIRROR
-- of the vendor queue, never the delivery source of truth — a downgraded reader
-- re-derives state from the vendor on the next sync.
-- ============================================================

DROP TABLE IF EXISTS social_scheduled_posts;
DROP TABLE IF EXISTS social_connected_accounts;

-- ============================================================
-- Version stamp removal
-- ============================================================
DELETE FROM schema_migrations WHERE version = 56;
