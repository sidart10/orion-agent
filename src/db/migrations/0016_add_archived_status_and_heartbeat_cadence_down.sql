-- Rollback Migration 0016: Remove heartbeat_cadence columns
-- Note: Status enum expansion requires no DDL rollback (SQLite TEXT column, no CHECK constraint)

ALTER TABLE para_projects DROP COLUMN heartbeat_cadence;
ALTER TABLE para_areas DROP COLUMN heartbeat_cadence;
