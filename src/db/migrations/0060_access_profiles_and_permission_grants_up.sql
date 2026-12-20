CREATE TABLE IF NOT EXISTS tool_access_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tool_key TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('allow', 'block')),
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('project', 'global')),
  project_path TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('pending', 'active', 'disabled')),
  request_id TEXT,
  source TEXT NOT NULL DEFAULT 'migrated' CHECK (source IN ('migrated', 'prompt', 'settings')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(tool_key, project_path),
  UNIQUE(request_id),
  CHECK ((scope_kind = 'global' AND project_path = '__global__') OR
         (scope_kind = 'project' AND project_path <> '__global__'))
);
CREATE INDEX IF NOT EXISTS idx_tool_access_lookup
  ON tool_access_rules(tool_key, project_path, state);
CREATE INDEX IF NOT EXISTS idx_tool_access_scope
  ON tool_access_rules(scope_kind, project_path, state);
CREATE INDEX IF NOT EXISTS idx_tool_access_effective_snapshot
  ON tool_access_rules(project_path, state, tool_key);

INSERT OR IGNORE INTO tool_access_rules
  (tool_key, decision, scope_kind, project_path, state, created_at, updated_at)
SELECT 'mcp__' || server_name || '__' || tool_name,
       permission,
       CASE WHEN project_path = '__global__' THEN 'global' ELSE 'project' END,
       project_path,
       CASE WHEN project_path = '__global__' OR permission = 'block' THEN 'active' ELSE 'disabled' END,
       created_at,
       updated_at
FROM mcp_tool_permissions
WHERE permission IN ('allow', 'block');

INSERT OR IGNORE INTO tool_access_rules
  (tool_key, decision, scope_kind, project_path, state, created_at, updated_at)
SELECT 'builtin::' || tool_name,
       CASE WHEN decision = 'deny' THEN 'block' ELSE 'allow' END,
       'global', '__global__', 'disabled',
       COALESCE(created_at, datetime('now')), COALESCE(updated_at, datetime('now'))
FROM tool_permission_memory
WHERE scope = 'permanent';

INSERT OR IGNORE INTO schema_migrations (version) VALUES (60);
