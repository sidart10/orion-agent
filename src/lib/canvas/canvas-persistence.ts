/**
 * @module canvas-persistence
 * @description Persistence layer for per-session canvas state. Uses raw SQL
 * via the db singleton (same pattern as useParaSync). Provides save/load/delete
 * operations for the canvas_state table.
 *
 * CRITICAL: This module must NOT import canvasStore to avoid circular deps.
 * Canvas state is passed in via CanvasStateToPersist parameter objects.
 *
 * Used by: canvasStore.switchCanvasSession (save/load on session switch)
 */

import { db } from '@/db'
import { logger } from '@/lib/logger'

// ── Types ──────────────────────────────────────────────────────────

/** The shape of canvas state that gets persisted to SQLite */
export interface CanvasStateToPersist {
  conversationId: string
  openTabs: string           // JSON stringified TabState[] (legacy active-canvas mirror)
  activeTabId: string | null
  mode: string | null
  activeFilePath: string | null
  // Retired DB columns retained as null writes for downgrade-safe schema compatibility.
  widgetSpec: string | null
  widgetTitle: string | null
  isCanvasOpen: boolean
  // Track C1 (0053): JSON stringified CanvasInstance[] — multi-canvas source of
  // truth. Null for pre-0053 rows (migrated on load by synthesizing Canvas 1
  // from the legacy single-canvas columns above).
  canvases: string | null
}

// ── SQL ────────────────────────────────────────────────────────────

const UPSERT_SQL = `
  INSERT INTO canvas_state (
    conversation_id, open_tabs, active_tab_id, mode,
    active_file_path, widget_spec, widget_title,
    is_canvas_open, canvases, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(conversation_id) DO UPDATE SET
    open_tabs = excluded.open_tabs,
    active_tab_id = excluded.active_tab_id,
    mode = excluded.mode,
    active_file_path = excluded.active_file_path,
    widget_spec = excluded.widget_spec,
    widget_title = excluded.widget_title,
    is_canvas_open = excluded.is_canvas_open,
    canvases = excluded.canvases,
    updated_at = excluded.updated_at
`.trim()

const SELECT_SQL = `
  SELECT conversation_id, open_tabs, active_tab_id, mode,
         active_file_path, widget_spec, widget_title,
         is_canvas_open, canvases, updated_at
  FROM canvas_state
  WHERE conversation_id = ?
`.trim()

const DELETE_SQL = `
  DELETE FROM canvas_state WHERE conversation_id = ?
`.trim()

// ── DB row shape (snake_case from SQLite) ──────────────────────────

interface CanvasStateRow {
  conversation_id: string
  open_tabs: string | null
  active_tab_id: string | null
  mode: string | null
  active_file_path: string | null
  widget_spec: string | null
  widget_title: string | null
  is_canvas_open: number  // SQLite integer: 0 or 1
  canvases: string | null  // Track C1 (0053): JSON CanvasInstance[] — null for legacy rows
  updated_at: string
}

// ── Public API ─────────────────────────────────────────────────────

/**
 * Save canvas state to DB using upsert (INSERT OR REPLACE).
 * Throws on DB errors — caller decides whether to swallow or propagate.
 */
export async function saveCanvasState(state: CanvasStateToPersist): Promise<void> {
  const now = new Date().toISOString()

  await db.execute(UPSERT_SQL, [
    state.conversationId,
    state.openTabs,
    state.activeTabId,
    state.mode,
    state.activeFilePath,
    state.widgetSpec,
    state.widgetTitle,
    state.isCanvasOpen ? 1 : 0,
    state.canvases,
    now,
  ])
}

/**
 * Load canvas state from DB for a conversation.
 * Returns null if no state exists or on DB error (logs warning, does not throw).
 */
export async function loadCanvasState(conversationId: string): Promise<CanvasStateToPersist | null> {
  try {
    const rows = await db.select<CanvasStateRow>(SELECT_SQL, [conversationId])

    if (!rows || rows.length === 0) {
      return null
    }

    const row = rows[0]
    return {
      conversationId: row.conversation_id,
      openTabs: row.open_tabs ?? '[]',
      activeTabId: row.active_tab_id,
      mode: row.mode,
      activeFilePath: row.active_file_path,
      widgetSpec: row.widget_spec,
      widgetTitle: row.widget_title,
      isCanvasOpen: row.is_canvas_open === 1,
      // Track C1 (0053): null for legacy single-canvas rows. The store load path
      // synthesizes Canvas 1 from the legacy columns above when this is null.
      canvases: row.canvases ?? null,
    }
  } catch (error) {
    logger.warn('[CanvasPersistence] Failed to load canvas state:', error)
    return null
  }
}

/**
 * Delete canvas state for a conversation.
 * Throws on DB errors — caller decides whether to swallow or propagate.
 */
export async function deleteCanvasState(conversationId: string): Promise<void> {
  await db.execute(DELETE_SQL, [conversationId])
}
