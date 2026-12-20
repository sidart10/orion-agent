-- ============================================================
-- Migration 0049 DOWN: drop credential_audit_log
-- PLAN-byok-credentials-2026-05-19, phase3-cost-safety, VAL-032
-- ============================================================

DROP INDEX IF EXISTS idx_credential_audit_log_timestamp;
DROP TABLE IF EXISTS credential_audit_log;

DELETE FROM schema_migrations WHERE version = 49;
