/**
 * MCP Server Permissions Schema
 *
 * Stores server-level trust decisions for MCP servers.
 * This enables "approve once, trust all tools" semantics.
 *
 * Trust Tiers:
 * - BAKED_IN: Ships with app, hardcoded trusted (not stored in DB)
 * - USER_CONNECTED: User explicitly connected via settings
 * - PROJECT_APPROVED: From .mcp.json, approved on first use
 * - DENIED: User explicitly blocked this server
 *
 * Epic A4 Phase 4 - MCP Permission Infrastructure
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
 * Trust levels for MCP servers
 *
 * Higher trust = fewer permission prompts
 */
export type McpServerTrust =
  | 'user_connected' // User explicitly added via settings - full trust
  | 'project_approved' // From .mcp.json, user approved - full trust
  | 'denied'; // User explicitly blocked - all tools denied

export const mcpServerPermissions = sqliteTable(
  'mcp_server_permissions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),

    /**
     * Server name (matches key in mcpServers config)
     * e.g., "github", "perplexity", "my-custom-api"
     */
    serverName: text('server_name').notNull(),

    /**
     * Trust level for this server
     * - user_connected: Full trust, user added via settings
     * - project_approved: Full trust, from .mcp.json + user approved
     * - denied: Blocked, all tools from this server denied
     */
    trust: text('trust', {
      enum: ['user_connected', 'project_approved', 'denied'],
    }).notNull(),

    /**
     * Optional project path for project_approved entries
     * NULL for user_connected (applies globally)
     * Set for project_approved (applies only in that project)
     */
    projectPath: text('project_path'),

    /**
     * Human-readable reason for the trust decision
     * e.g., "Connected via Orion settings", "Approved from project config"
     */
    reason: text('reason'),

    /**
     * When the permission was granted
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
    // Unique constraint: one entry per server per project (or global)
    uniqueIndex('unique_server_permission').on(
      table.serverName,
      table.projectPath
    ),
    // Fast lookup by server name
    index('idx_server_name').on(table.serverName),
    // Fast lookup by project path
    index('idx_project_path').on(table.projectPath),
  ]
);

// Type inference exports
export type McpServerPermission = typeof mcpServerPermissions.$inferSelect;
export type NewMcpServerPermission = typeof mcpServerPermissions.$inferInsert;
