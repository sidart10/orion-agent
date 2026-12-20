-- Migration 0061: Pi runtime session identity (Spec 7 / Task 12)
--
-- Additive, reversible columns on `conversations`:
--   runtime_session_id     — the REAL Pi session id (JSONL header identity),
--                            stamped transactionally on Pi completes
--   runtime_kind           — 'unknown' | 'legacy' | 'pi'; the first-resume
--                            probe (probePiSession) is the single classifier
--                            while ORION_PI_ONLY is off (adaptation 6):
--                            Pi-engine runs write 'pi', Claude-SDK runs leave
--                            'unknown', converted legacy rows become 'legacy'
--   legacy_sdk_session_id  — the Claude SDK session id preserved at
--                            conversion time (forensic / bridge input)
--
-- `sdk_session_id` is PRESERVED UNTOUCHED — downgrade and forensic safety.
-- The paired _down.sql is the reversibility record (the executed runner
-- chain has no down path by convention).

ALTER TABLE conversations ADD COLUMN runtime_session_id TEXT;
ALTER TABLE conversations ADD COLUMN runtime_kind TEXT NOT NULL DEFAULT 'unknown'
  CHECK (runtime_kind IN ('unknown','legacy','pi'));
ALTER TABLE conversations ADD COLUMN legacy_sdk_session_id TEXT;

INSERT OR IGNORE INTO schema_migrations (version) VALUES (61);
