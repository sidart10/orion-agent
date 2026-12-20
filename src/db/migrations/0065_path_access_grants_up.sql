-- Migration 0065: durable, operation-bound path grants (#587 Phase C2, D2).
-- One row = exactly one canonical resource (file, or directory with explicit
-- recursion) × exactly one operation capability × one scope. Capabilities
-- never imply one another (a write grant is not a read grant). Minted only
-- from a permission prompt whose pending record owns the resource identity.
-- Rust `path_grants.rs` is the sole writer; the active snapshot rides in the
-- per-query authority and is folded into the rule generation digest.
-- Rust also creates this table defensively in DbState::ensure_required_tables.

CREATE TABLE IF NOT EXISTS path_access_grants (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  resource_path TEXT NOT NULL CHECK (length(resource_path) > 0),
  capability TEXT NOT NULL CHECK (capability IN ('read', 'write', 'delete')),
  kind TEXT NOT NULL CHECK (kind IN ('file', 'directory')),
  recursive INTEGER NOT NULL DEFAULT 0 CHECK (recursive IN (0, 1)),
  scope_kind TEXT NOT NULL CHECK (scope_kind IN ('project', 'global')),
  project_path TEXT NOT NULL,
  decision TEXT NOT NULL DEFAULT 'allow' CHECK (decision IN ('allow')),
  state TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('pending', 'active', 'disabled')),
  revision INTEGER NOT NULL DEFAULT 1,
  request_id TEXT,
  source TEXT NOT NULL DEFAULT 'prompt' CHECK (source IN ('prompt', 'settings')),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(resource_path, capability, project_path),
  CHECK (
    (scope_kind = 'global' AND project_path = '__global__') OR
    (scope_kind = 'project' AND project_path <> '__global__')
  )
);

CREATE INDEX IF NOT EXISTS idx_path_grants_lookup
  ON path_access_grants(project_path, state, capability);
CREATE INDEX IF NOT EXISTS idx_path_grants_request
  ON path_access_grants(request_id);

INSERT OR IGNORE INTO schema_migrations (version) VALUES (65);
