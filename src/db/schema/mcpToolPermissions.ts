/**
 * MCP Tool Permissions Schema
 *
 * Stores per-tool permission rules for MCP server tools.
 * Enables fine-grained control: allow, ask (prompt user), or block
 * individual tools from MCP servers.
 *
 * IMPL-8: Tools & Services Redesign - MCP Tool Permission Infrastructure
 */

import {
  sqliteTable,
  text,
  integer,
  uniqueIndex,
  index,
} from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';

/**
 * Permission levels for individual MCP tools
 */
export type McpToolPermissionLevel = 'allow' | 'ask' | 'block';

export const mcpToolPermissions = sqliteTable(
  'mcp_tool_permissions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),

    /**
     * Server name (matches key in mcpServers config)
     * e.g., "github", "filesystem", "my-custom-mcp"
     */
    serverName: text('server_name').notNull(),

    /**
     * Tool name within the server
     * e.g., "read_file", "search_code", "create_issue"
     */
    toolName: text('tool_name').notNull(),

    /**
     * Permission level for this tool
     * - allow: Auto-approve without prompting
     * - ask: Prompt user each time (default)
     * - block: Silently deny
     */
    permission: text('permission', {
      enum: ['allow', 'ask', 'block'],
    })
      .notNull()
      .default('ask'),

    /**
     * Project path for project-scoped permissions.
     * Uses '__global__' sentinel for global permissions (apply everywhere).
     * NOT NULL so SQLite UNIQUE constraint works with UPSERT.
     */
    projectPath: text('project_path').notNull().default('__global__'),

    /**
     * When the permission was created
     */
    createdAt: text('created_at')
      .notNull()
      .default(sql`(datetime('now'))`),

    /**
     * When the permission was last updated
     */
    updatedAt: text('updated_at')
      .notNull()
      .default(sql`(datetime('now'))`),
  },
  (table) => [
    // Unique constraint: one permission per server+tool+project (or global)
    uniqueIndex('unique_tool_permission').on(
      table.serverName,
      table.toolName,
      table.projectPath
    ),
    // Fast lookup by server name (list all tool permissions for a server)
    index('idx_tool_perm_server').on(table.serverName),
    // Fast lookup by server+tool combo
    index('idx_tool_perm_server_tool').on(table.serverName, table.toolName),
  ]
);

// Type inference exports
export type McpToolPermission = typeof mcpToolPermissions.$inferSelect;
export type NewMcpToolPermission = typeof mcpToolPermissions.$inferInsert;
