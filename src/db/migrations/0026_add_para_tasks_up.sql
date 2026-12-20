-- Migration 0026: PARA Tasks Table (Command Center Phase 0)
-- Kanban-style task tracking with PARA linkage

CREATE TABLE IF NOT EXISTS para_tasks (
  id            TEXT PRIMARY KEY,
  title         TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'todo',
  priority      TEXT NOT NULL DEFAULT 'medium',
  due_date      TEXT,
  do_date       TEXT,
  assignee      TEXT,
  blocked_by    TEXT,
  project_id    TEXT,
  area_id       TEXT,
  parent_id     TEXT,
  url           TEXT,
  notes         TEXT,
  tags          TEXT,
  is_archived   INTEGER NOT NULL DEFAULT 0,
  source_path   TEXT NOT NULL,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  completed_at  TEXT
);

CREATE INDEX IF NOT EXISTS idx_para_tasks_status ON para_tasks(status);
CREATE INDEX IF NOT EXISTS idx_para_tasks_project ON para_tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_para_tasks_area ON para_tasks(area_id);
CREATE INDEX IF NOT EXISTS idx_para_tasks_due ON para_tasks(due_date);
CREATE INDEX IF NOT EXISTS idx_para_tasks_do ON para_tasks(do_date);
CREATE INDEX IF NOT EXISTS idx_para_tasks_parent ON para_tasks(parent_id);
CREATE INDEX IF NOT EXISTS idx_para_tasks_source ON para_tasks(source_path);
CREATE INDEX IF NOT EXISTS idx_para_tasks_archived ON para_tasks(is_archived);
