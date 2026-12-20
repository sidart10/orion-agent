-- ============================================================
-- Migration 0066: drop the social publishing MIRROR tables
-- ============================================================
--
-- The social publishing feature (`orion social` CLI, `orion-social` MCP
-- server, Settings → Social Accounts, Worker /social proxy) was removed. It
-- was never reachable end-to-end (the pooled vendor key was never
-- configured), so these tables hold no user data that anything reads.
--
-- Drops everything 0056_social_publishing_up.sql created. 0056 itself stays
-- shipped and untouched — existing installs already ran it.
--
-- Idempotent (IF EXISTS). Note: this .sql pair is the Drizzle artifact. The
-- verified executed path is `applyMigration0066` in
-- src/db/migrations/runner.ts.
-- ============================================================

DROP INDEX IF EXISTS idx_social_posts_status;
DROP INDEX IF EXISTS idx_social_posts_scheduled;
DROP INDEX IF EXISTS idx_social_posts_uid;
DROP INDEX IF EXISTS idx_social_posts_vendor_job;
DROP INDEX IF EXISTS idx_social_accounts_platform;
DROP INDEX IF EXISTS idx_social_accounts_uid;
DROP TABLE IF EXISTS social_scheduled_posts;
DROP TABLE IF EXISTS social_connected_accounts;

-- ============================================================
-- Version stamp
-- ============================================================
INSERT OR IGNORE INTO schema_migrations (version) VALUES (66);
