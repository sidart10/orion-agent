-- Migration 0013: PARA Entity Relations
-- Junction tables for many-to-many relations between resources, projects, and areas.
-- Inbox columns for direct target project/area references.

-- Junction: Resource <-> Project (many-to-many)
-- FK strategy:
--   ON DELETE RESTRICT: Prevents silent data loss when parent entity is deleted
--   ON UPDATE CASCADE: Handles Phase 0D ID migration (PK changes cascade to junction rows)
CREATE TABLE IF NOT EXISTS para_resource_projects (
  resource_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'yaml',
  last_synced_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (resource_id, project_id),
  FOREIGN KEY (resource_id) REFERENCES para_resources(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  FOREIGN KEY (project_id) REFERENCES para_projects(id) ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_res_proj_resource ON para_resource_projects(resource_id);
CREATE INDEX IF NOT EXISTS idx_res_proj_project ON para_resource_projects(project_id);
CREATE INDEX IF NOT EXISTS idx_res_proj_source ON para_resource_projects(source);

-- Junction: Resource <-> Area (many-to-many)
CREATE TABLE IF NOT EXISTS para_resource_areas (
  resource_id TEXT NOT NULL,
  area_id TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'yaml',
  last_synced_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (resource_id, area_id),
  FOREIGN KEY (resource_id) REFERENCES para_resources(id) ON DELETE RESTRICT ON UPDATE CASCADE,
  FOREIGN KEY (area_id) REFERENCES para_areas(id) ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_res_area_resource ON para_resource_areas(resource_id);
CREATE INDEX IF NOT EXISTS idx_res_area_area ON para_resource_areas(area_id);
CREATE INDEX IF NOT EXISTS idx_res_area_source ON para_resource_areas(source);
