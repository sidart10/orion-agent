/**
 * Derived MCP servers index.
 *
 * `.mcp.json` remains the source of truth. This table is a rebuildable mirror
 * populated by the sidecar boot/auth-change reconciler so later health/probe
 * work has a stable row to annotate.
 */
import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core';

export const mcpServersIndex = sqliteTable(
  'mcp_servers_index',
  {
    slug: text('slug').primaryKey(),
    source: text('source').notNull(),
    transport: text('transport').notNull(),
    authClass: text('auth_class').notNull(),
    addedVia: text('added_via').notNull().default('config'),
    addedAt: text('added_at').notNull(),
    lastProbeAt: text('last_probe_at'),
    healthStatus: text('health_status'),
    healthReason: text('health_reason'),
    authState: text('auth_state'),
    lastSuccessfulToolsAt: text('last_successful_tools_at'),
    toolCount: integer('tool_count').notNull().default(0),
    toolsJson: text('tools_json'),
    probeErrorCode: text('probe_error_code'),
  },
  (table) => [
    index('idx_mcp_servers_index_source').on(table.source),
    index('idx_mcp_servers_index_transport').on(table.transport),
    index('idx_mcp_servers_index_auth').on(table.authClass),
    index('idx_mcp_servers_index_health').on(table.healthStatus),
  ],
);

export type McpServersIndexEntry = typeof mcpServersIndex.$inferSelect;
export type NewMcpServersIndexEntry = typeof mcpServersIndex.$inferInsert;
