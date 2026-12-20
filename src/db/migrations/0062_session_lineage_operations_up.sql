-- Migration 0062: durable Pi lineage operation journal (Spec 9 / Task 4B.1)
--
-- A pending operation is committed before any target conversation/session row
-- or sidecar preparation. Target and source identities are therefore durable
-- text, not foreign keys. Rust revalidates canonical JSON and every digest at
-- the semantic boundary; SQLite enforces storage shape and result pairing.

CREATE TABLE IF NOT EXISTS session_lineage_operations (
  operation_id TEXT PRIMARY KEY NOT NULL
    CHECK (length(trim(operation_id)) > 0),
  target_session_id TEXT NOT NULL
    CHECK (length(trim(target_session_id)) > 0),
  target_conversation_id TEXT NOT NULL UNIQUE
    CHECK (length(trim(target_conversation_id)) > 0),
  mode TEXT NOT NULL
    CHECK (mode IN ('fork', 'merge')),
  canonical_parent_session_id TEXT NOT NULL
    CHECK (length(trim(canonical_parent_session_id)) > 0),
  canonical_parent_conversation_id TEXT NOT NULL
    CHECK (length(trim(canonical_parent_conversation_id)) > 0),
  ordered_source_conversation_ids_json TEXT NOT NULL
    CHECK (
      json_valid(ordered_source_conversation_ids_json) AND
      json_type(ordered_source_conversation_ids_json) = 'array' AND
      json_array_length(ordered_source_conversation_ids_json) BETWEEN 1 AND 40
    ),
  ordered_source_conversation_ids_digest TEXT NOT NULL
    CHECK (
      length(ordered_source_conversation_ids_digest) = 64 AND
      ordered_source_conversation_ids_digest NOT GLOB '*[^0-9a-f]*'
    ),
  source_snapshot_json TEXT NOT NULL
    CHECK (
      json_valid(source_snapshot_json) AND
      json_type(source_snapshot_json) = 'array' AND
      json_array_length(source_snapshot_json) >= 1
    ),
  bounded_transcript_json TEXT NOT NULL
    CHECK (
      json_valid(bounded_transcript_json) AND
      json_type(bounded_transcript_json) = 'array' AND
      json_array_length(bounded_transcript_json) <= 40
    ),
  target_cwd TEXT NOT NULL
    CHECK (length(trim(target_cwd)) > 0),
  display_name TEXT NOT NULL
    CHECK (length(trim(display_name)) > 0),
  request_snapshot_digest TEXT NOT NULL
    CHECK (
      length(request_snapshot_digest) = 64 AND
      request_snapshot_digest NOT GLOB '*[^0-9a-f]*'
    ),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'adopted')),
  sidecar_input_digest TEXT,
  prepared_action TEXT,
  prepared_runtime_kind TEXT,
  prepared_runtime_session_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
    CHECK (length(trim(created_at)) > 0),
  adopted_at TEXT,

  CHECK (operation_id = target_session_id),
  CHECK (
    (mode = 'fork' AND json_array_length(ordered_source_conversation_ids_json) = 1) OR
    (mode = 'merge' AND json_array_length(ordered_source_conversation_ids_json) >= 1)
  ),
  CHECK (
    json_array_length(source_snapshot_json) =
      json_array_length(ordered_source_conversation_ids_json)
  ),
  CHECK (
    status = 'pending' AND
    sidecar_input_digest IS NULL AND
    prepared_action IS NULL AND
    prepared_runtime_kind IS NULL AND
    prepared_runtime_session_id IS NULL AND
    adopted_at IS NULL
    OR
    status = 'adopted' AND
    sidecar_input_digest IS NOT NULL AND
    length(sidecar_input_digest) = 64 AND
    sidecar_input_digest NOT GLOB '*[^0-9a-f]*' AND
    prepared_action IS NOT NULL AND
    prepared_action IN ('cloned', 'seeded', 'existing') AND
    prepared_runtime_kind IS NOT NULL AND
    prepared_runtime_kind IN ('pi', 'unknown') AND
    adopted_at IS NOT NULL AND
    length(trim(adopted_at)) > 0 AND
    (
      prepared_action = 'cloned' AND
      prepared_runtime_kind = 'pi' AND
      prepared_runtime_session_id IS NOT NULL AND
      length(trim(prepared_runtime_session_id)) > 0
      OR
      prepared_action = 'seeded' AND
      prepared_runtime_kind = 'unknown' AND
      prepared_runtime_session_id IS NULL
      OR
      prepared_action = 'existing' AND
      (
        prepared_runtime_kind = 'pi' AND
        prepared_runtime_session_id IS NOT NULL AND
        length(trim(prepared_runtime_session_id)) > 0
        OR
        prepared_runtime_kind = 'unknown' AND
        prepared_runtime_session_id IS NULL
      )
    )
  )
) WITHOUT ROWID;

-- UPDATE-only guards are insufficient: SQLite REPLACE can delete/reinsert a
-- conflicting row without running DELETE triggers when recursive triggers are
-- off. Reject every insert whose operation or target is already journaled.
CREATE TRIGGER IF NOT EXISTS trg_session_lineage_operations_insert_collision
BEFORE INSERT ON session_lineage_operations
FOR EACH ROW
WHEN EXISTS (
  SELECT 1
  FROM session_lineage_operations AS existing
  WHERE existing.operation_id = NEW.operation_id
     OR existing.target_session_id = NEW.target_session_id
     OR existing.target_conversation_id = NEW.target_conversation_id
)
BEGIN
  SELECT RAISE(ABORT, 'session lineage operation or target already journaled');
END;

-- Journal rows are durable receipts. The down migration uses DROP TABLE,
-- which does not execute row DELETE triggers, and explicitly drops this guard.
CREATE TRIGGER IF NOT EXISTS trg_session_lineage_operations_delete_protected
BEFORE DELETE ON session_lineage_operations
FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'session lineage operation journal is append-only');
END;

CREATE TRIGGER IF NOT EXISTS trg_session_lineage_operations_request_immutable
BEFORE UPDATE OF
  operation_id,
  target_session_id,
  target_conversation_id,
  mode,
  canonical_parent_session_id,
  canonical_parent_conversation_id,
  ordered_source_conversation_ids_json,
  ordered_source_conversation_ids_digest,
  source_snapshot_json,
  bounded_transcript_json,
  target_cwd,
  display_name,
  request_snapshot_digest,
  created_at
ON session_lineage_operations
FOR EACH ROW
WHEN NOT (
  NEW.operation_id IS OLD.operation_id AND
  NEW.target_session_id IS OLD.target_session_id AND
  NEW.target_conversation_id IS OLD.target_conversation_id AND
  NEW.mode IS OLD.mode AND
  NEW.canonical_parent_session_id IS OLD.canonical_parent_session_id AND
  NEW.canonical_parent_conversation_id IS OLD.canonical_parent_conversation_id AND
  NEW.ordered_source_conversation_ids_json IS OLD.ordered_source_conversation_ids_json AND
  NEW.ordered_source_conversation_ids_digest IS OLD.ordered_source_conversation_ids_digest AND
  NEW.source_snapshot_json IS OLD.source_snapshot_json AND
  NEW.bounded_transcript_json IS OLD.bounded_transcript_json AND
  NEW.target_cwd IS OLD.target_cwd AND
  NEW.display_name IS OLD.display_name AND
  NEW.request_snapshot_digest IS OLD.request_snapshot_digest AND
  NEW.created_at IS OLD.created_at
)
BEGIN
  SELECT RAISE(ABORT, 'session lineage request snapshot is immutable');
END;

CREATE TRIGGER IF NOT EXISTS trg_session_lineage_operations_adoption_immutable
BEFORE UPDATE OF
  status,
  sidecar_input_digest,
  prepared_action,
  prepared_runtime_kind,
  prepared_runtime_session_id,
  adopted_at
ON session_lineage_operations
FOR EACH ROW
WHEN OLD.status = 'adopted' AND NOT (
  NEW.status IS OLD.status AND
  NEW.sidecar_input_digest IS OLD.sidecar_input_digest AND
  NEW.prepared_action IS OLD.prepared_action AND
  NEW.prepared_runtime_kind IS OLD.prepared_runtime_kind AND
  NEW.prepared_runtime_session_id IS OLD.prepared_runtime_session_id AND
  NEW.adopted_at IS OLD.adopted_at
)
BEGIN
  SELECT RAISE(ABORT, 'session lineage adoption result is immutable');
END;

INSERT OR IGNORE INTO schema_migrations (version) VALUES (62);
