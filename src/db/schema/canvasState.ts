/**
 * Canvas State Schema (Drizzle ORM)
 *
 * Session-scoped canvas persistence. Each conversation can have
 * at most one canvas_state row, keyed by conversation_id (PK + FK).
 *
 * JSON columns (stored as TEXT, parsed by application):
 *   - open_tabs: TabState[]        (legacy single-canvas — active canvas mirror)
 *   - widget_spec: retired renderer state (legacy column; always written null)
 *   - canvases: CanvasInstance[]   (Track C1 multi-canvas — source of truth)
 *
 * Track C1 (migration 0053): `canvases` is the new multi-canvas source of truth.
 * The legacy single-canvas columns (open_tabs, active_tab_id, mode,
 * active_file_path) are still written from the active canvas. Retired widget
 * columns remain in the schema for migration compatibility and are written null.
 */
import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';
import { conversations } from './conversations';

export const canvasState = sqliteTable(
  'canvas_state',
  {
    conversationId: text('conversation_id')
      .primaryKey()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    openTabs: text('open_tabs'),           // JSON: TabState[] (legacy active-canvas mirror)
    activeTabId: text('active_tab_id'),
    mode: text('mode'),
    activeFilePath: text('active_file_path'),
    widgetSpec: text('widget_spec'),        // Retired renderer state; compatibility only
    widgetTitle: text('widget_title'),
    isCanvasOpen: integer('is_canvas_open').default(0),
    // Track C1 (0053): nullable JSON: CanvasInstance[] — multi-canvas source of truth.
    canvases: text('canvases'),
    updatedAt: text('updated_at').notNull(),
  }
);

export type CanvasState = typeof canvasState.$inferSelect;
export type NewCanvasState = typeof canvasState.$inferInsert;
