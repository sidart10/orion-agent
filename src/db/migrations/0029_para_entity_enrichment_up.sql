-- Migration 0029: PARA Entity Enrichment (Phase 2+3)
-- Promotes fields from metadata JSON to first-class columns

-- Projects: +7 columns
ALTER TABLE para_projects ADD COLUMN description TEXT;
ALTER TABLE para_projects ADD COLUMN tags TEXT;
ALTER TABLE para_projects ADD COLUMN owner TEXT;
ALTER TABLE para_projects ADD COLUMN goal TEXT;
ALTER TABLE para_projects ADD COLUMN start_date TEXT;
ALTER TABLE para_projects ADD COLUMN estimated_completion TEXT;
ALTER TABLE para_projects ADD COLUMN progress INTEGER;

-- Areas: +4 columns
ALTER TABLE para_areas ADD COLUMN description TEXT;
ALTER TABLE para_areas ADD COLUMN tags TEXT;
ALTER TABLE para_areas ADD COLUMN responsibility TEXT;
ALTER TABLE para_areas ADD COLUMN goals TEXT;

-- Resources: +4 columns
ALTER TABLE para_resources ADD COLUMN description TEXT;
ALTER TABLE para_resources ADD COLUMN tags TEXT;
ALTER TABLE para_resources ADD COLUMN type TEXT;
ALTER TABLE para_resources ADD COLUMN source_url TEXT;

-- New indexes
CREATE INDEX IF NOT EXISTS idx_para_projects_owner ON para_projects(owner);
CREATE INDEX IF NOT EXISTS idx_para_resources_type ON para_resources(type);
