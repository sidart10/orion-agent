/**
 * @module types/canvas
 * @description Shared canvas types used across the application.
 * Extracted from canvasStore to decouple lib modules (e.g., file-router)
 * from the store layer.
 */

import type { WorkbookData } from '@/lib/canvas/spreadsheet-io'

/** Canvas editor modes — determines which editor component is rendered */
export type CanvasMode =
  | 'document'
  | 'plaintext'
  | 'code'
  | 'spreadsheet'
  | 'pdf'
  | 'htmlpreview'
  | 'presentation'
  | 'image'
  | 'video'
  | 'audio'
  | 'fallback'

/**
 * Tab kinds — Track C2 (2026-06-01). A canvas tab is either an `artifact` tab
 * (the existing file/media/pdf/html tabs, backed by `filePath`/`mode`) OR a
 * `tool-panel` tab (a typed functional panel — diff, terminal, background tasks,
 * …). Both kinds live together in ONE tab row.
 *
 * DEFAULT is `'artifact'`: every existing tab and opener keeps working
 * unchanged. `kind` is optional-with-default at creation — consumers that read
 * `tab.kind` should treat `undefined` as `'artifact'`.
 */
export type TabKind = 'artifact' | 'tool-panel'

/**
 * The typed functional panels a `tool-panel` tab can hold. The canvas launcher
 * (CanvasTabBar, `TOOL_PANEL_ORDER`) offers only `preview`, `diff` and
 * `background-tasks`; the other types have no launcher entry.
 */
export type ToolPanelType =
  | 'preview'
  | 'diff'
  | 'terminal'
  | 'files'
  | 'background-tasks'
  | 'plan'

/** Represents a single open tab in the canvas */
export interface TabState {
  id: string
  /**
   * Discriminant for the tab body (Track C2). Optional-with-default: when
   * absent it is treated as `'artifact'` so every pre-C2 tab/consumer is
   * unaffected. `'tool-panel'` tabs carry a {@link TabState.toolPanelType}.
   */
  kind?: TabKind
  /**
   * The functional-panel type for a `tool-panel` tab (Track C2). Only set when
   * `kind === 'tool-panel'`; undefined for artifact tabs.
   */
  toolPanelType?: ToolPanelType
  /**
   * For a `background-tasks` tool-panel tab pinned to ONE run (Track C4): the
   * task-run id whose activity this canvas opens on. Set by
   * `pinRunToNewCanvas(runId)` → `openToolPanel('background-tasks', {pinnedRunId})`.
   * Undefined for the un-pinned (aggregate-rail) background-tasks panel and for
   * every other tab kind. The panel uses it to SEED its selected run; the
   * global rail still lists every run, so the user can switch away.
   */
  pinnedRunId?: string
  filePath: string
  fileName: string
  extension: string
  mode: CanvasMode
  isDirty: boolean
  /**
   * Per-tab in-memory HTML content for artifact tabs (mode === 'htmlpreview'
   * with a buffer:// filePath). Null for non-HTML tabs. Migrated from the
   * former single global `htmlContent` root field (IMPL-007) so each open
   * HTML artifact keeps its own content instead of clobbering the others.
   */
  htmlContent: string | null
  /**
   * Per-tab streaming flag for HTML artifacts (IMPL-013, Phase P5). True while
   * the HTML tool is mid-stream (status === 'streaming') so the UI can show a
   * "streaming…" indicator on this tab while other tabs' final `htmlContent`
   * is preserved. Cleared once `finalizeStreamingHtml` commits the result.
   */
  htmlStreaming: boolean
  /**
   * Per-tab in-progress HTML content captured during streaming (IMPL-013).
   * Kept separate from the final `htmlContent` so a partial render can be shown
   * distinct from the committed artifact. Null when not streaming.
   */
  htmlStreamingContent: string | null
  /**
   * The originating tool-call id that opened this tab via `beginHtmlStream`
   * (IMPL-034). Tags the tab so the interceptor's authoritative final commit
   * (`finalizeStreamingHtmlForTool`) lands on the SAME tab the stream opened
   * instead of creating a duplicate via the atomic `openHtmlArtifact` path.
   * Null for tabs that were never opened as a streaming HTML artifact, and
   * cleared once the stream is finalized.
   */
  streamingToolId: string | null
}

/** Tracks the currently open file in the canvas */
export interface CanvasFileState {
  /** Absolute path to the file on disk */
  filePath: string
  /** File name for display in header */
  fileName: string
  /** File extension (lowercase, no dot) */
  extension: string
}

/** Valid formats for the set_content bridge */
export const VALID_FORMATS = ['text', 'markdown', 'html'] as const
export type ValidFormat = (typeof VALID_FORMATS)[number]

export interface PendingSetContent {
  content: string
  format?: ValidFormat
}

/**
 * A single canvas instance — Track C1 multi-canvas refactor (2026-06-01).
 *
 * `canvases[]` in the store is the source of truth; the top-level
 * `openTabs`/`activeTabId` + active-tab-scoped fields on the store MIRROR the
 * active instance (denormalized — see canvasStore mirrorOf/updateActiveCanvas).
 * Each instance owns its OWN tab set, so switching between numbered canvases
 * (`Canvas 1`, `Canvas 2`, …) via the chat-header pills isolates one canvas's
 * tabs from another's.
 */
export interface CanvasInstance {
  /** Stable internal id — generateCanvasId(). NOT the display number. */
  id: string
  /** 1-based monotonic display number (max+1; never reused after a remove). */
  ordinal: number
  /** This canvas's open tabs (isolated from other canvases). */
  openTabs: TabState[]
  /** The active tab id within this canvas (null when empty). */
  activeTabId: string | null
  /** Active-tab-scoped mirror fields (projected to the store when active). */
  mode: CanvasMode | null
  activeFile: CanvasFileState | null
  isDirty: boolean
  lastSaved: string | null
  editorContent: Record<string, unknown> | null
  pendingSetContent: PendingSetContent | null
  workbookData: WorkbookData | null
  /**
   * C2 seam — do NOT populate in C1. Reserved for the artifact-set canvas kind
   * (background-task / diff-approval canvases) added in Track C2.
   */
  kind?: 'artifact-set'
}
