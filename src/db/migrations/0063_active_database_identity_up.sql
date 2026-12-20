-- Migration 0063: immutable per-database instance identity.
-- The singleton binds serialized query authority to the exact logical SQLite
-- database, in addition to the operating-system file identity.
--
-- This artifact is the one-way pre-63 bootstrap representation. The inlined
-- runner in runner.ts is authoritative for idempotent stamped-state validation,
-- missing-guard repair, and rollback-only behavioral guard probes. Refuse a
-- stamped database or pre-existing named guard here instead of trusting or
-- repairing state this standalone SQL artifact cannot behaviorally attest.

DROP TABLE IF EXISTS temp.orion_0063_artifact_preflight;
CREATE TEMP TABLE orion_0063_artifact_preflight (
  conflict_count INTEGER NOT NULL CHECK (conflict_count = 0)
);
INSERT INTO temp.orion_0063_artifact_preflight (conflict_count)
SELECT COUNT(*) FROM schema_migrations WHERE version = 63;
INSERT INTO temp.orion_0063_artifact_preflight (conflict_count)
SELECT COUNT(*)
FROM sqlite_master
WHERE type = 'trigger'
  AND name IN (
    'trg_orion_database_identity_insert_immutable',
    'trg_orion_database_identity_update_immutable',
    'trg_orion_database_identity_delete_immutable'
  );
DROP TABLE temp.orion_0063_artifact_preflight;

CREATE TABLE IF NOT EXISTS orion_database_identity (
  singleton INTEGER PRIMARY KEY NOT NULL
    CHECK (singleton = 1),
  instance_id TEXT NOT NULL UNIQUE
    CHECK (
      length(instance_id) = 64 AND
      instance_id = lower(instance_id) AND
      instance_id NOT GLOB '*[^0-9a-f]*'
    )
) WITHOUT ROWID;

INSERT INTO orion_database_identity (singleton, instance_id)
SELECT 1, lower(hex(randomblob(32)))
WHERE NOT EXISTS (SELECT 1 FROM orion_database_identity);

CREATE TEMP TABLE orion_0063_artifact_identity_check (
  valid INTEGER NOT NULL CHECK (valid = 1)
);
INSERT INTO temp.orion_0063_artifact_identity_check (valid)
SELECT CASE
  WHEN COUNT(*) = 1 AND SUM(
    CASE
      WHEN singleton = 1
        AND length(instance_id) = 64
        AND instance_id = lower(instance_id)
        AND instance_id NOT GLOB '*[^0-9a-f]*'
      THEN 1 ELSE 0
    END
  ) = 1
  THEN 1 ELSE 0
END
FROM orion_database_identity;
DROP TABLE temp.orion_0063_artifact_identity_check;

CREATE TRIGGER IF NOT EXISTS trg_orion_database_identity_insert_immutable
BEFORE INSERT ON orion_database_identity
FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM orion_database_identity)
BEGIN
  SELECT RAISE(ABORT, 'Orion database identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS trg_orion_database_identity_update_immutable
BEFORE UPDATE ON orion_database_identity
FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'Orion database identity is immutable');
END;

CREATE TRIGGER IF NOT EXISTS trg_orion_database_identity_delete_immutable
BEFORE DELETE ON orion_database_identity
FOR EACH ROW
BEGIN
  SELECT RAISE(ABORT, 'Orion database identity is immutable');
END;

INSERT OR IGNORE INTO schema_migrations (version) VALUES (63);
