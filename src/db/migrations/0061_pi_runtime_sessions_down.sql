-- Migration 0061 DOWN: remove the Pi runtime session identity columns.
--
-- Reversibility record (Spec 7 / Task 12): the columns are additive and
-- `sdk_session_id` was never touched, so dropping them restores the exact
-- pre-0061 shape. Requires SQLite >= 3.35 (ALTER TABLE DROP COLUMN).

ALTER TABLE conversations DROP COLUMN runtime_session_id;
ALTER TABLE conversations DROP COLUMN runtime_kind;
ALTER TABLE conversations DROP COLUMN legacy_sdk_session_id;

DELETE FROM schema_migrations WHERE version = 61;
