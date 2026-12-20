-- Migration 0028: Task Enrichment Phase 1
-- Sequential IDs, attribution, estimates, recurrence, sort order, activity log

ALTER TABLE para_tasks ADD COLUMN seq INTEGER;
ALTER TABLE para_tasks ADD COLUMN created_by TEXT;
ALTER TABLE para_tasks ADD COLUMN completed_by TEXT;
ALTER TABLE para_tasks ADD COLUMN estimate_minutes INTEGER;
ALTER TABLE para_tasks ADD COLUMN recurrence TEXT;
ALTER TABLE para_tasks ADD COLUMN sort_order INTEGER;
ALTER TABLE para_tasks ADD COLUMN activity TEXT;

CREATE INDEX IF NOT EXISTS idx_para_tasks_seq ON para_tasks(source_path, seq);
CREATE INDEX IF NOT EXISTS idx_para_tasks_assignee ON para_tasks(assignee);
CREATE INDEX IF NOT EXISTS idx_para_tasks_recurrence ON para_tasks(recurrence);
