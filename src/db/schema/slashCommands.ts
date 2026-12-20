/**
 * Slash Commands Schema
 *
 * Stores registered slash commands for the command registry.
 * Commands can be builtin, SDK-discovered, skill-based, or custom.
 *
 * Epic A5.7: Slash Command Registry
 */

import {
  sqliteTable,
  text,
  integer,
  uniqueIndex,
  index,
} from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';

// Re-export types from shared location for backward compatibility
export type { CommandSourceDB as CommandSource, CommandCategory } from '@/types/commands';
import { COMMAND_SOURCES_DB, COMMAND_CATEGORIES } from '@/types/commands';

// =============================================================================
// Table Definition
// =============================================================================

export const slashCommands = sqliteTable(
  'slash_commands',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    name: text('name').notNull(),
    description: text('description'),
    source: text('source', {
      enum: COMMAND_SOURCES_DB,
    }).notNull(),
    category: text('category', {
      enum: COMMAND_CATEGORIES,
    }).default('custom'),
    priority: integer('priority').default(100),
    isEnabled: integer('is_enabled', { mode: 'boolean' }).default(true),
    skillPath: text('skill_path'),
    createdAt: text('created_at').default(sql`(datetime('now'))`),
    updatedAt: text('updated_at').default(sql`(datetime('now'))`),
  },
  (table) => [
    // Unique constraint on name
    uniqueIndex('unique_command_name').on(table.name),
    // Fast lookup by source
    index('idx_commands_source').on(table.source),
    // Fast lookup for enabled commands
    index('idx_commands_enabled').on(table.isEnabled),
    // Category + priority for sorted display
    index('idx_commands_category_priority').on(table.category, table.priority),
  ]
);

// =============================================================================
// Type Inference Exports
// =============================================================================

export type SlashCommand = typeof slashCommands.$inferSelect;
export type NewSlashCommand = typeof slashCommands.$inferInsert;
