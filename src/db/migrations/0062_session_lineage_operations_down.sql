-- Migration 0062 DOWN: remove the durable Pi lineage operation journal.

-- Unstamp first so an interrupted down is recovered by the next migration run.
DELETE FROM schema_migrations WHERE version = 62;

DROP TRIGGER IF EXISTS trg_session_lineage_operations_adoption_immutable;
DROP TRIGGER IF EXISTS trg_session_lineage_operations_request_immutable;
DROP TRIGGER IF EXISTS trg_session_lineage_operations_delete_protected;
DROP TRIGGER IF EXISTS trg_session_lineage_operations_insert_collision;
DROP TABLE IF EXISTS session_lineage_operations;
