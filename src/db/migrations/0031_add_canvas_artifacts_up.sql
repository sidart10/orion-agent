CREATE TABLE IF NOT EXISTS canvas_artifacts (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  spec TEXT NOT NULL,
  thumbnail TEXT,
  tags TEXT,
  project_id TEXT,
  source_conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  is_archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_canvas_artifacts_name ON canvas_artifacts(name);
CREATE INDEX IF NOT EXISTS idx_canvas_artifacts_tags ON canvas_artifacts(tags);
CREATE INDEX IF NOT EXISTS idx_canvas_artifacts_project ON canvas_artifacts(project_id);
CREATE INDEX IF NOT EXISTS idx_canvas_artifacts_source ON canvas_artifacts(source_conversation_id);
CREATE INDEX IF NOT EXISTS idx_canvas_artifacts_archived ON canvas_artifacts(is_archived);
CREATE INDEX IF NOT EXISTS idx_canvas_artifacts_created ON canvas_artifacts(created_at);
