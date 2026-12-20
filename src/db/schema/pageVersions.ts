import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core';

/**
 * Page Versions table - stores content snapshots for version history
 *
 * Each row is a full content snapshot of a PARA entity page.
 * SHA-256 content hashing prevents duplicate saves when content
 * has not changed. Auto-saves are pruned at 90 days, manual saves
 * at 365 days.
 */
export const pageVersions = sqliteTable(
  'page_versions',
  {
    // Primary key with prefix format: pver_xxx
    id: text('id').primaryKey(),

    // PARA entity reference (project, area, resource, etc.)
    entityId: text('entity_id').notNull(),

    // Entity type: 'project', 'area', 'resource', etc.
    entityType: text('entity_type').notNull(),

    // SHA-256 hash of content for deduplication
    contentHash: text('content_hash').notNull(),

    // Full content snapshot
    content: text('content').notNull(),

    // Optional user-provided label for manual saves
    label: text('label'),

    // Unix timestamp in milliseconds
    createdAt: integer('created_at').notNull(),

    // 0 = auto-save, 1 = manual save
    isManual: integer('is_manual').notNull().default(0),
  },
  (table) => [
    index('idx_page_versions_entity').on(table.entityId),
    index('idx_page_versions_entity_type').on(table.entityId, table.entityType),
    index('idx_page_versions_created').on(table.createdAt),
  ]
);

// Type inference exports
export type PageVersion = typeof pageVersions.$inferSelect;
export type NewPageVersion = typeof pageVersions.$inferInsert;
