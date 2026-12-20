-- ============================================================
-- Migration 0059: derived MCP servers index
-- WFS-mcp-server-catalog-google-expansion Wave 2
-- ============================================================
--
-- This .sql pair is the Drizzle artifact. The executed path is
-- `applyMigration0059` in src/db/migrations/runner.ts.
--
-- `.mcp.json` remains the source of truth. The sidecar reconciler rebuilds this
-- mirror at boot/auth-change from normalized persisted config. Probe columns
-- stay NULL until the Wave 3 MCP health framework writes them.

CREATE TABLE IF NOT EXISTS mcp_servers_index (
  slug          TEXT PRIMARY KEY,
  source        TEXT NOT NULL,
  transport     TEXT NOT NULL,
  auth_class    TEXT NOT NULL,
  added_via     TEXT NOT NULL DEFAULT 'config',
  added_at      TEXT NOT NULL DEFAULT (datetime('now')),
  last_probe_at TEXT,
  health_status TEXT,
  health_reason TEXT,
  auth_state TEXT,
  last_successful_tools_at TEXT,
  tool_count INTEGER NOT NULL DEFAULT 0,
  tools_json TEXT,
  probe_error_code TEXT
);

CREATE INDEX IF NOT EXISTS idx_mcp_servers_index_source
  ON mcp_servers_index(source);
CREATE INDEX IF NOT EXISTS idx_mcp_servers_index_transport
  ON mcp_servers_index(transport);
CREATE INDEX IF NOT EXISTS idx_mcp_servers_index_auth
  ON mcp_servers_index(auth_class);
CREATE INDEX IF NOT EXISTS idx_mcp_servers_index_health
  ON mcp_servers_index(health_status);

INSERT OR IGNORE INTO schema_migrations (version) VALUES (59);
