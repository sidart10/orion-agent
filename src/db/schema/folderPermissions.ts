/**
 * Folder Permissions Schema
 * Smart Permission System - Phase 2: Folder-Level Permissions
 *
 * When a folder is allowed, all file operations within it auto-allow.
 * Session rules are cleared when session ends.
 * Permanent rules persist across sessions.
 */

import {
  sqliteTable,
  text,
  integer,
  uniqueIndex,
  index,
} from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';

export const folderPermissions = sqliteTable(
  'folder_permissions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    folderPath: text('folder_path').notNull(),
    permission: text('permission', { enum: ['allow', 'deny'] }).notNull(),
    scope: text('scope', { enum: ['session', 'permanent'] }).notNull(),
    sessionId: text('session_id'), // NULL for permanent
    tools: text('tools'), // JSON array: ['Read', 'Write', 'Edit'] or null for all
    createdAt: text('created_at').default(sql`(datetime('now'))`),
    updatedAt: text('updated_at').default(sql`(datetime('now'))`),
  },
  (table) => [
    // Unique constraint for deduplication
    // Note: SQLite doesn't support COALESCE in unique index, so we use a partial workaround
    uniqueIndex('unique_folder_permission').on(
      table.folderPath,
      table.scope,
      table.sessionId
    ),
    // Fast hierarchical lookup
    index('idx_folder_path').on(table.folderPath),
  ]
);

// Type exports
export type FolderPermission = typeof folderPermissions.$inferSelect;
export type NewFolderPermission = typeof folderPermissions.$inferInsert;

// File tools that support folder permissions
export const FILE_TOOLS = ['Read', 'Write', 'Edit', 'Grep', 'Glob'] as const;
export type FileTool = (typeof FILE_TOOLS)[number];
