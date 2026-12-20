/**
 * Canvas Artifacts Schema (Drizzle ORM)
 *
 * Named, persistent HTML Canvas artifacts that survive beyond their
 * originating conversation. Two flavors:
 *   - Project-scoped (project_id set): discoverable in project mode, updatable
 *   - Global (project_id null): browseable in gallery, created from ad-hoc sessions
 *
 * Supports tagging, search, and gallery display.
 */
import { sqliteTable, text, integer, index } from 'drizzle-orm/sqlite-core';
import { conversations } from './conversations';

export const canvasArtifacts = sqliteTable(
  'canvas_artifacts',
  {
    // Primary key: art_xxxxxxxxxxxx
    id: text('id').primaryKey(),

    // User-provided display name
    name: text('name').notNull(),

    // Optional description
    description: text('description'),

    // HTML artifact content. The legacy column name is retained for migration safety.
    spec: text('spec').notNull(),

    // Base64-encoded PNG thumbnail captured from the Canvas preview
    thumbnail: text('thumbnail'),

    // Comma-separated tags for filtering
    tags: text('tags'),

    // Project binding (nullable) -- when set, artifact is discoverable in project mode
    // Uses PARA project ID (e.g., 'proj_xxxxxxxxxxxx')
    projectId: text('project_id'),

    // Which conversation created this artifact (weak FK)
    sourceConversationId: text('source_conversation_id')
      .references(() => conversations.id, { onDelete: 'set null' }),

    // Archive flag
    isArchived: integer('is_archived').notNull().default(0),

    // Timestamps (ISO format)
    createdAt: text('created_at').notNull(),
    updatedAt: text('updated_at').notNull(),
  },
  (table) => [
    index('idx_canvas_artifacts_name').on(table.name),
    index('idx_canvas_artifacts_tags').on(table.tags),
    index('idx_canvas_artifacts_project').on(table.projectId),
    index('idx_canvas_artifacts_source').on(table.sourceConversationId),
    index('idx_canvas_artifacts_archived').on(table.isArchived),
    index('idx_canvas_artifacts_created').on(table.createdAt),
  ]
);

export type CanvasArtifact = typeof canvasArtifacts.$inferSelect;
export type NewCanvasArtifact = typeof canvasArtifacts.$inferInsert;
