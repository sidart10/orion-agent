-- Rollback Migration 0013: PARA Entity Relations
DROP TABLE IF EXISTS para_resource_projects;
DROP TABLE IF EXISTS para_resource_areas;
-- Note: Cannot DROP COLUMN in SQLite < 3.35.0.
-- Inbox columns (target_project_id, target_area_id) left in place on rollback (harmless NULLs).
