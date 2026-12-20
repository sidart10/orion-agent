-- Rollback Migration 0012: Remove session type sync triggers
DROP TRIGGER IF EXISTS sync_session_type_on_conv_update;
DROP TRIGGER IF EXISTS sync_session_type_on_index_update;
DELETE FROM schema_migrations WHERE version = 12;
