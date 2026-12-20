-- ============================================================
-- Migration 0059 DOWN: derived MCP servers index
-- WFS-mcp-server-catalog-google-expansion Wave 2
-- ============================================================

DROP INDEX IF EXISTS idx_mcp_servers_index_health;
DROP INDEX IF EXISTS idx_mcp_servers_index_auth;
DROP INDEX IF EXISTS idx_mcp_servers_index_transport;
DROP INDEX IF EXISTS idx_mcp_servers_index_source;
DROP TABLE IF EXISTS mcp_servers_index;

DELETE FROM schema_migrations WHERE version = 59;
