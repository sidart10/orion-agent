-- Migration 0016: Add heartbeat_cadence column to para_projects and para_areas
-- Part of PARA Infrastructure Fixes plan
-- Status enum expansion ('archived') requires no DDL change (SQLite TEXT column)

ALTER TABLE para_projects ADD COLUMN heartbeat_cadence TEXT;
ALTER TABLE para_areas ADD COLUMN heartbeat_cadence TEXT;
