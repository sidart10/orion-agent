/**
 * Durable, operation-bound path grants (Migration 0065, #587 Phase C2, D2).
 *
 * One row = exactly one canonical resource (file, or directory with explicit
 * recursion) × exactly one operation capability × one scope. Capabilities
 * never imply one another. Rust (`src-tauri/src/path_grants.rs`) is the sole
 * writer; the active snapshot rides in the per-query authority.
 */

import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';

export type PathGrantCapability = 'read' | 'write' | 'delete';
export type PathGrantKind = 'file' | 'directory';

export const pathAccessGrants = sqliteTable(
  'path_access_grants',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    resourcePath: text('resource_path').notNull(),
    capability: text('capability', { enum: ['read', 'write', 'delete'] }).notNull(),
    kind: text('kind', { enum: ['file', 'directory'] }).notNull(),
    recursive: integer('recursive').notNull().default(0),
    scopeKind: text('scope_kind', { enum: ['project', 'global'] }).notNull(),
    projectPath: text('project_path').notNull(),
    decision: text('decision', { enum: ['allow'] }).notNull().default('allow'),
    state: text('state', { enum: ['pending', 'active', 'disabled'] }).notNull().default('active'),
    revision: integer('revision').notNull().default(1),
    requestId: text('request_id'),
    source: text('source', { enum: ['prompt', 'settings'] }).notNull().default('prompt'),
    createdAt: text('created_at').notNull().default(sql`(datetime('now'))`),
    updatedAt: text('updated_at').notNull().default(sql`(datetime('now'))`),
  },
  (table) => [
    uniqueIndex('unique_path_access_grant').on(table.resourcePath, table.capability, table.projectPath),
    index('idx_path_grants_lookup').on(table.projectPath, table.state, table.capability),
    index('idx_path_grants_request').on(table.requestId),
  ],
);

export type PathAccessGrant = typeof pathAccessGrants.$inferSelect;
export type NewPathAccessGrant = typeof pathAccessGrants.$inferInsert;
