/**
 * Tool Permission Memory Schema
 *
 * Stores per-tool permission rules for the "Always allow X" feature.
 * Session rules are cleared when session ends.
 * Permanent rules persist across sessions.
 *
 * Phase 0 Permission Infrastructure
 */

import {
  sqliteTable,
  text,
  integer,
  uniqueIndex,
  index,
} from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';

export const toolPermissionMemory = sqliteTable(
  'tool_permission_memory',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    toolName: text('tool_name').notNull(),
    inputPattern: text('input_pattern'), // NULL = all inputs for this tool
    decision: text('decision', { enum: ['allow', 'deny'] }).notNull(),
    scope: text('scope', { enum: ['session', 'permanent'] }).notNull(),
    sessionId: text('session_id'), // NULL for permanent rules
    createdAt: text('created_at').default(sql`(datetime('now'))`),
    updatedAt: text('updated_at').default(sql`(datetime('now'))`),
  },
  (table) => [
    // Unique constraint for deduplication
    // CRITICAL FIX (2026-01-31): Must match SQL constraint (tool_name, scope, session_id)
    // NOT (tool_name, input_pattern, session_id) - that was a schema mismatch
    uniqueIndex('unique_tool_rule').on(
      table.toolName,
      table.scope,
      table.sessionId
    ),
    // Fast lookup index
    index('idx_tool_memory_lookup').on(table.toolName, table.sessionId),
  ]
);

// Type inference exports
export type ToolPermissionMemory = typeof toolPermissionMemory.$inferSelect;
export type NewToolPermissionMemory = typeof toolPermissionMemory.$inferInsert;
