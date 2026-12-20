/**
 * @module canvasStore
 * @description Central Zustand store managing all canvas state including open tabs,
 * active files, editor modes, and dirty state tracking. Provides actions for file CRUD
 * operations and coordinates with file-io.ts for persistence.
 *
 * Responsibilities:
 * - Track open tabs with multi-file support and LRU eviction (max 10 tabs)
 * - Manage active file state, mode detection, and dirty/saved status
 * - Coordinate canvas visibility, fullscreen mode, and HTML artifact display
 * - Bridge imperative editor ref for MCP set_content operations
 * - Handle spreadsheet workbook data lifecycle
 *
 * Used by: CanvasPanel, CanvasColumn, CanvasTabBar, useCanvasToolInterceptor,
 * useCanvasDropZone, TiptapEditor, KeyboardShortcutProvider, AppShell, FileTree
 */

import { create } from 'zustand';
import type { Editor } from '@tiptap/react';
import type { SelectionEvent, SelectionRect } from '@/types/canvas-selection';
import type {
  BeginVisualAnnotationInput,
  VisualAnnotationDomTarget,
  VisualAnnotationDraft,
  VisualAnnotationGeometry,
  VisualAnnotationIntent,
  VisualAnnotationMarkKind,
  VisualAnnotationModeState,
  VisualAnnotationScreenshot,
  VisualAnnotationViewportMode,
} from '@/types/canvas-annotation';
import {
  EMPTY_VISUAL_ANNOTATION_STATE,
  resolveVisualAnnotationSurface,
} from '@/types/canvas-annotation';
import type { SelectionSelectInput } from '@/lib/canvas/bridge';
import type { WorkbookData } from '@/lib/canvas/spreadsheet-io';
import { saveCanvasState, loadCanvasState } from '@/lib/canvas/canvas-persistence';
import type { CanvasStateToPersist } from '@/lib/canvas/canvas-persistence';
import { IMAGE_EXTENSIONS, VIDEO_EXTENSIONS, AUDIO_EXTENSIONS } from '@/lib/canvas/constants';
import { resolveVaultPath } from '@/lib/path-service';
import { writeCanvasFile } from '@/lib/canvas/file-io';

// ── Types ──────────────────────────────────────────────────────────

/**
 * Canvas types — re-exported from shared types for backward compatibility.
 * TabState / CanvasFileState / PendingSetContent / CanvasInstance moved to
 * `@/types/canvas` (Track C1, 2026-06-01) so lib + DB modules can reference
 * them without importing the store. Consumers that import them from
 * `@/stores/canvasStore` (CanvasTabBar, tests) keep working via this re-export.
 */
export type {
  CanvasMode,
  TabState,
  TabKind,
  ToolPanelType,
  CanvasFileState,
  PendingSetContent,
  CanvasInstance,
} from '@/types/canvas';
import type {
  CanvasMode,
  TabState,
  ToolPanelType,
  CanvasFileState,
  PendingSetContent,
  CanvasInstance,
  ValidFormat,
} from '@/types/canvas';
import { VALID_FORMATS } from '@/types/canvas';

/** Runtime validation set — must match CanvasMode union */
const VALID_CANVAS_MODES = new Set<string>([
  'document',
  'plaintext',
  'code',
  'spreadsheet',
  'pdf',
  'htmlpreview',
  'presentation',
  'image',
  'video',
  'audio',
  'fallback',
]);

function mediaModeForExtension(extension: string): CanvasMode | null {
  if (IMAGE_EXTENSIONS.has(extension)) return 'image';
  if (VIDEO_EXTENSIONS.has(extension)) return 'video';
  if (AUDIO_EXTENSIONS.has(extension)) return 'audio';
  return null;
}

/**
 * A single relayed console entry from an agent-generated canvas iframe
 * (IMPL-024 DevTools console relay).
 *
 * Produced inside the sandboxed iframe by the console-override script in
 * `html-artifact-template.ts`, forwarded to the parent via
 * `window.orion.events.emit('console', entry)`, received by the IMPL-019b
 * parent-endpoint `events.emit` handler, and pushed into
 * {@link CanvasStore.consoleBuffer} by `appendConsoleEntry`. Rendered by
 * `CanvasConsolePanel`.
 *
 * `args` are PRE-SERIALIZED to JSON-safe values inside the iframe (circular
 * refs, DOM nodes, and oversized strings are made safe before they cross the
 * bridge), so this type never carries live objects.
 */
export interface ConsoleEntry {
  /** The console level / source — the 12 overridden methods plus error hooks. */
  level:
    | 'log'
    | 'error'
    | 'warn'
    | 'info'
    | 'debug'
    | 'table'
    | 'group'
    | 'groupEnd'
    | 'trace'
    | 'dir'
    | 'time'
    | 'timeEnd';
  /** Pre-serialized arguments (safe to render — no circular refs / live nodes). */
  args: unknown[];
  /** Epoch milliseconds the entry was produced inside the iframe. */
  ts: number;
  /** Optional stack trace (errors / unhandledrejection / trace). */
  stack?: string;
}

/**
 * A pending vault-write proposal staged by the canvas bridge's
 * `vault.proposeWrite` method (IMPL-028, AI-WITH-YOU rule #7 `silent-capture-or-edit`).
 *
 * When canvas-generated code asks to save a file into the vault, the bridge
 * handler ENQUEUES one of these — it NEVER writes to disk. `VaultWritePreviewPanel`
 * renders each proposal as a diff (proposed `contents` vs the current on-disk
 * file, or vs empty for a new file) with Apply / Edit / Discard. Only the user's
 * explicit Apply click (`applyProposal`) performs the actual filesystem write.
 *
 * `path` is vault-ROOT-RELATIVE (the bridge's SafePathSchema already rejected
 * traversal / absolute paths). `applyProposal` resolves it against the active
 * vault root via `resolveVaultPath` before writing.
 */
/**
 * The review state of a {@link WriteProposal} in the Diff/Approval queue (Track
 * C3). A proposal is `pending` until the user acts on it:
 *   - Approve  → `applyProposal` (the ONLY write path) removes it from the queue.
 *   - Reject   → `discardProposal` removes it from the queue (no write).
 *   - Request changes → `requestChangesProposal` transitions it to
 *     `changes-requested`, keeping it in the queue (flagged, NOT written, NOT
 *     discarded) so the agent / user can iterate. The user still owns the final
 *     Approve/Reject move from there.
 */
export type WriteProposalStatus = 'pending' | 'changes-requested';

export interface WriteProposal {
  /** Unique id of the proposal (the bridge returns this to the iframe). */
  proposalId: string;
  /** Vault-root-relative target path (e.g. `Resources/notes/recipe.html`). */
  path: string;
  /** The full proposed file contents (≤ 5 MB — enforced at the schema boundary). */
  contents: string;
  /** Optional short human-readable note shown in the preview panel. */
  summary?: string;
  /** Epoch milliseconds the proposal was enqueued (for stable ordering). */
  createdAt: number;
  /**
   * Review state (Track C3). Defaults to `pending` at enqueue. The Diff/Approval
   * panel renders the three user-owned actions; only the user's explicit Approve
   * click writes the file (AI-WITH-YOU rule #7 `silent-capture-or-edit`).
   */
  status: WriteProposalStatus;
  /**
   * Optional feedback text captured when the user clicks "Request changes". Shown
   * in the queue beside the flagged proposal so the agent knows what to revise.
   */
  changeRequest?: string;
  /**
   * Provenance for the staged write.
   * The conversation that staged the write, captured at enqueue from the store's
   * active `conversationId`. Null when no conversation is active. Surfaced in the
   * panel so every proposal shows its source.
   */
  conversationId: string | null;
}

/**
 * A single tab's entry in a {@link CanvasSnapshot} — the structured, queryable
 * view of an open canvas tab returned by {@link CanvasStore.getCanvasSnapshot}.
 * Consumed by the `mcp__canvas__canvas_snapshot` tool's frontend bridge (IMPL-002c)
 * so the agent can reason about what is currently in the canvas. Derived from
 * {@link TabState}; carries content PRESENCE/SIZE, never the raw content itself.
 */
export interface CanvasSnapshotTab {
  /** Stable tab id. */
  id: string;
  /** The tab's render mode (htmlpreview, code, document, …). */
  mode: CanvasMode;
  /** Backing file path (or a `buffer://…` sentinel for in-memory artifacts). */
  filePath: string;
  /** The tab's content type — its lowercase file extension, or null when none. */
  contentType: string | null;
  /**
   * Length of the tab's in-memory HTML content (TabState.htmlContent), or 0 when
   * the tab has no HTML content. Derived size — never the content itself.
   */
  htmlContentLength: number;
}

export interface CanvasSnapshotVisualAnnotation {
  status: 'idle' | 'active';
  unavailableReason?: string;
  surface?: Extract<VisualAnnotationModeState, { status: 'active' }>['surface'];
  viewportMode?: VisualAnnotationViewportMode;
  markKind?: VisualAnnotationMarkKind;
  intent?: VisualAnnotationIntent;
  hasDraft?: boolean;
  hasGeometry?: boolean;
  hasNote?: boolean;
  hasDomTarget?: boolean;
  hasScreenshot?: boolean;
  geometry?: VisualAnnotationGeometry;
  domTarget?: VisualAnnotationDomTarget;
  screenshot?: Omit<VisualAnnotationScreenshot, 'dataUrl'>;
}

/**
 * Structured snapshot of the live canvas state — the real, queryable replacement
 * for the deleted `get_state` prose stub (AMENDMENT 2026-05-04 S4 / IMPL-002c).
 * Returned by {@link CanvasStore.getCanvasSnapshot} and surfaced to the agent via
 * the `mcp__canvas__canvas_snapshot` tool. Answers "what is currently in the
 * canvas?".
 */
export interface CanvasSnapshot {
  /** Every open canvas tab, in tab order. Empty array when the canvas is empty. */
  tabs: CanvasSnapshotTab[];
  /** The active tab's id, or null when no tab is active. */
  activeTabId: string | null;
  visualAnnotation: CanvasSnapshotVisualAnnotation;
  /**
   * The canvas dimensions in CSS pixels. Resolved by the frontend bridge from the
   * live canvas DOM; the store selector reports null (the sidecar/store has no DOM
   * measurement). Shape kept stable so the bridge can fill it in.
   */
  dimensions: { width: number; height: number } | null;
  /**
   * The canvas scroll position in CSS pixels. Resolved by the frontend bridge from
   * the live canvas DOM; the store selector reports null. Shape kept stable so the
   * bridge can fill it in.
   */
  scrollPosition: { x: number; y: number } | null;
}

// ── Store Interface ────────────────────────────────────────────────

export interface CanvasStore {
  // Session scoping (Phase 2: Per-session canvas state)
  conversationId: string | null;

  // Visibility (backward compat with Story 1.6)
  isCanvasOpen: boolean;

  // Mode + file tracking (Story 7.1)
  mode: CanvasMode | null;
  activeFile: CanvasFileState | null;
  isDirty: boolean;
  lastSaved: string | null;
  editorContent: Record<string, unknown> | null;

  // Editor ref — imperative bridge for MCP set_content (NOT reactive state)
  editorRef: { current: Editor | null };

  // Queue for set_content that arrives before editor mounts
  pendingSetContent: PendingSetContent | null;

  // HTML artifact mode — in-memory HTML content rendered via srcdoc.
  // Content now lives per-tab on TabState.htmlContent (IMPL-007); these
  // actions write to / create the active tab rather than a global field.
  setHtmlContent: (html: string | null) => void;
  openHtmlArtifact: (html: string, title?: string) => void;

  // HTML streaming (IMPL-013, Phase P5) — per-tab streaming of HTML artifacts,
  // mirroring the inline spec-streaming pair below. updateStreamingHtml writes
  // in-progress content onto the tab tagged with the given toolId + sets its
  // htmlStreaming flag; finalizeStreamingHtml commits the final HTML to
  // htmlContent + clears the flag on the active tab.
  //
  // IMPL-034 activates this sink: updateStreamingHtml is rAF-throttled
  // (mirroring updateStreamingSpec). R1 (CODE_REVIEW): it now takes a `toolId`
  // and writes ONLY the tab whose `streamingToolId === toolId`, so two
  // concurrent canvas-html tool calls never cross-contaminate each other's tab.
  // The throttle coalesces per-toolId pending writes into a SINGLE rAF drain.
  // The tool-correlated finalize pair below opens the streaming tab early and
  // commits the authoritative html onto that same tab.
  updateStreamingHtml: (toolId: string, html: string) => void;
  finalizeStreamingHtml: (html: string) => void;
  /**
   * Abort an in-flight HTML stream (R2, CODE_REVIEW) — clears the stuck
   * `htmlStreaming` flags so a cancelled/errored canvas-html tool never leaves
   * its tab wedged at `htmlStreaming:true` forever (perpetual gold chip,
   * bridgeless render). Commits whatever partial was streamed so far as the
   * tab's `htmlContent` (best-effort: a partial render beats a blank tab), then
   * clears `htmlStreaming`/`htmlStreamingContent`/`streamingToolId`.
   *
   * With a `toolId`, aborts only that tool's tab; without one, aborts EVERY
   * streaming tab (the machine abort paths call it argument-less). Cancels any
   * pending rAF and drops the matching pending-html buffer. No-op when no
   * matching streaming tab exists.
   */
  abortStreamingHtml: (toolId?: string) => void;
  /**
   * Open-or-reuse an htmlpreview artifact tab BEFORE any partials arrive
   * (IMPL-034). The streaming HTML tool emits `content_block_start` first, then
   * `input_json_delta` partials, then the complete tool message — but the atomic
   * `openHtmlArtifact` path only creates a tab on complete. `beginHtmlStream`
   * creates (or reuses, keyed by `toolId`) the destination tab up front, empty,
   * with `htmlStreaming:true` + `streamingToolId:toolId`, so the rAF-throttled
   * partials have a tab to mutate. Idempotent for the same `toolId`.
   */
  beginHtmlStream: (toolId: string, title?: string) => void;
  /**
   * Commit the authoritative final HTML onto the SAME tab the stream opened
   * (IMPL-034). Finds the tab whose `streamingToolId === toolId`, writes
   * `htmlContent`, clears all streaming flags + `streamingToolId`, and cancels
   * any pending rAF. The interceptor (IMPL-035) calls this on the complete tool
   * message so the final commit lands on the streamed tab — no duplicate. No-op
   * when no tab carries the given `toolId`.
   */
  finalizeStreamingHtmlForTool: (toolId: string, html: string) => void;

  // Spreadsheet mode (Story 2.6)
  workbookData: WorkbookData | null;

  // Fullscreen mode (resizable canvas)
  isCanvasFullscreen: boolean;

  // Multi-canvas (Track C1, 2026-06-01) — `canvases[]` is the source of truth.
  // The top-level `openTabs`/`activeTabId` + active-tab-scoped fields above are
  // a DENORMALIZED MIRROR of the active instance (see mirrorOf/updateActiveCanvas),
  // kept as real state fields so the ~44 existing consumers + unit tests that
  // read/setState `openTabs`/`activeTabId` directly keep working unchanged.
  canvases: CanvasInstance[];
  activeCanvasId: string | null;

  // Multi-file tabs (Story 3.5) — MIRROR of the active canvas's tab set.
  openTabs: TabState[];
  activeTabId: string | null;

  // Selection state (Universal Selection Toolbar)
  selection: SelectionEvent | null;
  selectionRect: SelectionRect | null;

  // Visual annotation mode (T1, OpenDesign canvas control plane). This is the
  // single source of truth for visual mark-up over rendered previews/images.
  // Tiptap document text selection remains native and does not enter this mode.
  visualAnnotation: VisualAnnotationModeState;

  // HTML preview viewport controls (T6). A single active viewport remains the
  // source of truth for annotation coordinates; compare mode renders passive
  // sibling previews beside the active viewport.
  htmlPreviewViewportMode: Extract<VisualAnnotationViewportMode, 'desktop' | 'tablet' | 'mobile'>;
  htmlPreviewCompareMode: boolean;
  setHtmlPreviewViewportMode: (
    mode: Extract<VisualAnnotationViewportMode, 'desktop' | 'tablet' | 'mobile'>,
  ) => void;
  setHtmlPreviewCompareMode: (active: boolean) => void;

  // DevTools console relay (IMPL-024) — forwarded console.* output + uncaught
  // errors from agent-generated canvas iframes. Wired into the OrionBridge
  // parent endpoint as `onConsoleEvent: appendConsoleEntry` (HtmlPreview's
  // buildBridgeDeps). Capped at MAX_CONSOLE_ENTRIES (LRU — oldest evicted).
  consoleBuffer: ConsoleEntry[];
  appendConsoleEntry: (entry: ConsoleEntry) => void;
  clearConsoleBuffer: () => void;

  // Deprecated preview pointer path — routed through visualAnnotation state.
  // The boolean remains for HtmlPreview bridge compatibility until T3 migrates
  // preview annotations fully to the new visual annotation pipeline.
  // Visual editor — iframe element-pick mode (IMPL-025, Cursor's pattern).
  // `pickModeActive` is the parent-owned toggle: when true, HtmlPreview pushes
  // the flag into the iframe (via the per-endpoint EventEmitter `pick-mode`
  // event) so the in-iframe pick script highlights hovered elements and a click
  // freezes the selection. `lastSelection` holds the most recent validated
  // SelectionSelectInput the iframe forwarded — wired via the parent endpoint's
  // `onSelectionEvent: recordSelection` callback (FIND-016: selection.select is a
  // parent endpoint METHOD invoked by the child, NOT an events.on subscription).
  // `recordSelection` also auto-clears pickModeActive (one capture per arm).
  pickModeActive: boolean;
  lastSelection: SelectionSelectInput | null;
  togglePickMode: () => void;
  setPickMode: (active: boolean) => void;
  recordSelection: (payload: SelectionSelectInput) => void;
  // IMPL-026: clear the captured visual-editor element pick (`lastSelection`)
  // after it is consumed by the next chat message OR when the user dismisses the
  // CanvasSelectionChip. Distinct from `clearSelection` below, which clears the
  // Universal Selection Toolbar marquee (`selection`/`selectionRect`).
  clearLastSelection: () => void;
  enterVisualAnnotationMode: (input?: BeginVisualAnnotationInput) => boolean;
  exitVisualAnnotationMode: () => void;
  setVisualAnnotationMarkKind: (markKind: VisualAnnotationMarkKind) => void;
  setVisualAnnotationIntent: (intent: VisualAnnotationIntent) => void;
  setVisualAnnotationNote: (note: string) => void;
  setVisualAnnotationGeometry: (geometry: VisualAnnotationGeometry) => void;
  setVisualAnnotationScreenshot: (screenshot: VisualAnnotationScreenshot) => void;
  setVisualAnnotationDomTarget: (domTarget: VisualAnnotationDomTarget) => void;

  // Vault-write proposals (IMPL-028 + Track C3) — the AI-WITH-YOU seam for ALL
  // staged vault writes from canvas code. When canvas code asks to save a vault
  // file, the bridge handler calls `enqueueWriteProposal` (it NEVER writes) and
  // the proposal lands here; the DiffApprovalPanel (canvas `diff` tool-panel)
  // surfaces a per-file diff with the three user-owned actions: Approve
  // (`applyProposal` — the ONLY filesystem write, gated behind the explicit
  // click), Reject (`discardProposal`), and Request changes
  // (`requestChangesProposal` — flags the proposal without writing or
  // discarding). No silent vault mutation is possible from canvas code (rule #7
  // `silent-capture-or-edit`). This is a GLOBAL queue (NOT per-canvas) — every
  // canvas routes through this single approval seam.
  pendingWrites: WriteProposal[];
  /** Stage a proposal (NEVER writes). Returns the new proposalId. */
  enqueueWriteProposal: (input: { path: string; contents: string; summary?: string }) => string;
  /**
   * Perform the actual write for a proposal (the user's explicit Apply move) and
   * remove it from the queue. Resolves the vault-relative path against the active
   * vault root, then writes via the existing `writeCanvasFile` plugin-fs seam.
   * Resolves false (and leaves the queue unchanged) when the id is unknown.
   */
  applyProposal: (proposalId: string) => Promise<boolean>;
  /**
   * Edit a proposal in place — the user's "Edit before applying" move. Replaces
   * the staged `contents` (and optionally the `summary`); the proposal stays
   * pending so the user still owns the final Apply. No-op for an unknown id.
   */
  editProposal: (proposalId: string, patch: { contents?: string; summary?: string }) => void;
  /** Drop a proposal without writing (the user's Reject / Discard move). No-op if absent. */
  discardProposal: (proposalId: string) => void;
  /**
   * Request changes on a proposal (Track C3 — the third AI-WITH-YOU action). The
   * proposal stays in the queue, transitions to `changes-requested`, and records
   * the optional `feedback`. It does NOT write and does NOT discard — the user
   * keeps ownership and the agent can revise. No-op for an unknown id.
   */
  requestChangesProposal: (proposalId: string, feedback?: string) => void;

  // Selection actions
  setSelection: (selection: SelectionEvent | null, rect: SelectionRect | null) => void;
  clearSelection: () => void;

  // Session scoping actions (Phase 2)
  setConversationId: (id: string) => void;

  // Legacy actions (Story 1.6)
  openCanvas: () => void;
  closeCanvas: () => void;
  toggleCanvas: () => void;

  // File actions (Story 7.1)
  openFile: (filePath: string, mode: CanvasMode) => void;
  closeFile: () => void;
  setDirty: (dirty: boolean) => void;
  setEditorContent: (content: Record<string, unknown>) => void;
  markSaved: () => void;

  // Tab actions (Story 3.5)
  removeTab: (tabId: string) => void;
  switchTab: (tabId: string) => void;
  setTabDirty: (tabId: string, dirty: boolean) => void;

  // Tool-panel tabs (Track C2, 2026-06-01) — open a typed functional panel
  // (diff / terminal / background-tasks / …) as a tab BESIDE artifact tabs in
  // the active canvas. Dedup: if a tool-panel of that type already exists in
  // the active canvas, switch to it instead of duplicating. Routed through
  // updateActiveCanvas (per-canvas, same chokepoint as openFile/openBuffer).
  openToolPanel: (type: ToolPanelType, opts?: { title?: string; pinnedRunId?: string }) => void;

  /**
   * Open a NEW numbered canvas pinned to one background run (Track C4 — the
   * per-run-canvas seam). Creates a fresh canvas, then opens the
   * `background-tasks` tool-panel in it seeded with `pinnedRunId`, so the panel
   * pre-selects that run. Returns the new canvas id. The global run-rail still
   * lists every run; the pin only seeds the initial selection (R5: opt-in only,
   * never auto for every run). Used by the background-run dispatch site when the
   * user explicitly backgrounds a run.
   */
  pinRunToNewCanvas: (runId: string) => string;

  // Multi-canvas actions (Track C1, 2026-06-01)
  /** Append a new empty canvas (ordinal = max+1), make it active, return its id. */
  createCanvas: () => string;
  /** Make the given canvas active and re-project its fields into the mirror. */
  switchCanvas: (canvasId: string) => void;
  /**
   * Remove a canvas. NOT `closeCanvas` (that is the existing visibility toggle).
   * Removing the active canvas hands off to an adjacent one; removing the last
   * canvas empties the mirror (canvas closed, null mode/tabs).
   */
  removeCanvas: (canvasId: string) => void;

  // Snapshot selector (IMPL-002c) — single canonical read of the live canvas
  // state for the mcp__canvas__canvas_snapshot tool's frontend bridge. Maps the
  // open tabs + active tab into the structured
  // CanvasSnapshot shape. dimensions/scrollPosition are filled by the bridge from
  // the live DOM (the store reports them as null).
  getCanvasSnapshot: () => CanvasSnapshot;

  // Spreadsheet actions (Story 2.8)
  setWorkbookData: (data: WorkbookData | null) => void;

  // Fullscreen actions
  toggleCanvasFullscreen: () => void;

  // Buffer mode (untitled in-memory content, no backing file)
  openBuffer: (mode: CanvasMode, title?: string) => void;

  // set_content bridge actions
  setPendingSetContent: (content: string, format?: string) => void;
  clearPendingSetContent: () => void;

  // Store reset (Phase 9: sign-out data isolation)
  reset: () => void;
}

// ── Helpers ────────────────────────────────────────────────────────

/** Extract file name from an absolute path (cross-platform safe) */
function extractFileName(filePath: string): string {
  // Use both separators to handle Windows (\) and Unix (/) paths
  const sep = filePath.lastIndexOf('/') !== -1 ? '/' : '\\';
  const idx = filePath.lastIndexOf(sep);
  return idx === -1 ? filePath : filePath.slice(idx + 1) || filePath;
}

/** Extract lowercase extension (no dot) from a file name */
function extractExtension(fileName: string): string {
  const dotIdx = fileName.lastIndexOf('.');
  return dotIdx > 0 ? fileName.slice(dotIdx + 1).toLowerCase() : '';
}

/** Max number of open tabs */
const MAX_TABS = 5;

/**
 * Max entries kept in the DevTools console relay buffer (IMPL-024). When the
 * 501st entry arrives, the oldest is evicted (LRU) so a spammy `console.log`
 * loop inside an agent canvas can never grow the buffer without bound.
 */
export const MAX_CONSOLE_ENTRIES = 500;

/** Sentinel prefix for in-memory buffer tabs (no backing file on disk) */
export const BUFFER_PREFIX = 'buffer://';

/** Check if a filePath represents an in-memory buffer */
export function isBufferPath(filePath: string): boolean {
  return filePath.startsWith(BUFFER_PREFIX);
}

/** Generate a unique tab ID */
function generateTabId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return Math.random().toString(36).slice(2);
}

/** Generate a unique write-proposal ID (IMPL-028). */
function generateProposalId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `wp-${crypto.randomUUID()}`;
  }
  return `wp-${Math.random().toString(36).slice(2)}`;
}

/**
 * Display labels for the tool-panel types (Track C2). The launcher menu + the
 * tab label both read from this single source so the wording stays consistent.
 */
export const TOOL_PANEL_LABELS: Record<ToolPanelType, string> = {
  preview: 'Preview',
  diff: 'Diff',
  terminal: 'Terminal',
  files: 'Files',
  'background-tasks': 'Background tasks',
  plan: 'Plan',
};

/** Generate a unique canvas ID (Track C1) — distinct from the display ordinal. */
function generateCanvasId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `canvas-${crypto.randomUUID()}`;
  }
  return `canvas-${Math.random().toString(36).slice(2)}`;
}

// ── Multi-canvas mirror machinery (Track C1, 2026-06-01) ─────────────
//
// `canvases[]` is the source of truth. The store also keeps the active
// instance's tab-set + active-tab-scoped fields as REAL top-level fields (the
// "mirror") so existing selectors / setState({openTabs}) consumers + tests work
// unchanged. Every mutating action that touches the active canvas funnels its
// patch through `updateActiveCanvas`, which applies the patch to BOTH the active
// instance in `canvases[]` AND the top-level mirror — the single chokepoint that
// keeps them in lockstep.

/** The 12 active-tab-scoped fields that mirror the active canvas instance. */
type CanvasMirrorFields = Pick<
  CanvasInstance,
  | 'openTabs'
  | 'activeTabId'
  | 'mode'
  | 'activeFile'
  | 'isDirty'
  | 'lastSaved'
  | 'editorContent'
  | 'pendingSetContent'
  | 'workbookData'
>;

/** Empty mirror — projected when there is no active canvas. */
const EMPTY_MIRROR: CanvasMirrorFields = {
  openTabs: [],
  activeTabId: null,
  mode: null,
  activeFile: null,
  isDirty: false,
  lastSaved: null,
  editorContent: null,
  pendingSetContent: null,
  workbookData: null,
};

/** Project the active canvas's fields into the top-level mirror shape. */
function mirrorOf(canvases: CanvasInstance[], activeCanvasId: string | null): CanvasMirrorFields {
  const active = activeCanvasId ? canvases.find((c) => c.id === activeCanvasId) : undefined;
  if (!active) return { ...EMPTY_MIRROR };
  return {
    openTabs: active.openTabs,
    activeTabId: active.activeTabId,
    mode: active.mode,
    activeFile: active.activeFile,
    isDirty: active.isDirty,
    lastSaved: active.lastSaved,
    editorContent: active.editorContent,
    pendingSetContent: active.pendingSetContent,
    workbookData: active.workbookData,
  };
}

/**
 * Build a CanvasInstance from the current top-level mirror fields (Track C1).
 * Used to lazily synthesize Canvas 1 from a fresh / test-reset store whose
 * `canvases` is empty but whose mirror may already hold tabs (e.g. a raw
 * `setState({openTabs})`). This keeps `canvases[]` reconciled with the mirror
 * the moment any multi-canvas-aware code path runs.
 */
function instanceFromMirror(
  state: Pick<CanvasStore, keyof CanvasMirrorFields>,
  id: string,
  ordinal: number,
): CanvasInstance {
  return {
    id,
    ordinal,
    openTabs: state.openTabs,
    activeTabId: state.activeTabId,
    mode: state.mode,
    activeFile: state.activeFile,
    isDirty: state.isDirty,
    lastSaved: state.lastSaved,
    editorContent: state.editorContent,
    pendingSetContent: state.pendingSetContent,
    workbookData: state.workbookData,
  };
}

/**
 * Ensure there is an active canvas, reconciling `canvases[]` with the mirror.
 *
 * Returns the resolved `{canvases, activeCanvasId}`. When `canvases` is empty
 * (fresh store OR a raw test `setState({openTabs})` that bypassed the
 * chokepoint), synthesize Canvas 1 (ordinal 1) FROM the current mirror so no
 * tab state is lost. When `activeCanvasId` is stale, fall back to the first
 * canvas. This is the seam that makes the denormalized mirror robust against
 * direct setState writes.
 */
function ensureActiveCanvas(state: CanvasStore): {
  canvases: CanvasInstance[];
  activeCanvasId: string;
} {
  let canvases = state.canvases;
  let activeCanvasId = state.activeCanvasId;

  if (canvases.length === 0) {
    const id = generateCanvasId();
    canvases = [instanceFromMirror(state, id, 1)];
    activeCanvasId = id;
    return { canvases, activeCanvasId };
  }

  // Stale/missing active id → reconcile to the first canvas.
  if (!activeCanvasId || !canvases.some((c) => c.id === activeCanvasId)) {
    activeCanvasId = canvases[0].id;
  }
  return { canvases, activeCanvasId };
}

/**
 * The single chokepoint for every active-canvas mutation (Track C1).
 *
 * Reconciles via `ensureActiveCanvas`, applies `patch` to the active instance,
 * then returns `{canvases, activeCanvasId, ...mirror}` so the caller's `set()`
 * updates BOTH the source of truth AND the top-level mirror in one shot. The
 * patch carries the SAME field names as the mirror (the actions already compute
 * `openTabs`/`mode`/… from the live mirror), so a partial patch updates exactly
 * the fields the action touched and leaves the rest of the active instance
 * intact. Global (non-canvas-scoped) fields like `isCanvasOpen` are set inline
 * by the caller alongside the spread of this return value.
 */
function updateActiveCanvas(
  state: CanvasStore,
  patch: Partial<CanvasMirrorFields> | ((c: CanvasInstance) => Partial<CanvasMirrorFields>),
): {
  canvases: CanvasInstance[];
  activeCanvasId: string;
} & CanvasMirrorFields {
  const { canvases: reconciled, activeCanvasId } = ensureActiveCanvas(state);
  const canvases = reconciled.map((c) => {
    if (c.id !== activeCanvasId) return c;
    const resolved = typeof patch === 'function' ? patch(c) : patch;
    return { ...c, ...resolved };
  });
  return { canvases, activeCanvasId, ...mirrorOf(canvases, activeCanvasId) };
}

// ── Store ──────────────────────────────────────────────────────────

const initialCanvasState = {
  conversationId: null as string | null,
  isCanvasOpen: false,
  mode: null as CanvasMode | null,
  activeFile: null as CanvasFileState | null,
  isDirty: false,
  lastSaved: null as string | null,
  editorContent: null as Record<string, unknown> | null,
  pendingSetContent: null as PendingSetContent | null,
  workbookData: null as WorkbookData | null,
  isCanvasFullscreen: false,
  // Multi-canvas source of truth (Track C1). Empty at boot — the first
  // canvas-touching action lazily synthesizes Canvas 1 via ensureActiveCanvas.
  canvases: [] as CanvasInstance[],
  activeCanvasId: null as string | null,
  // Mirror of the active canvas's tab set (kept in lockstep via updateActiveCanvas).
  openTabs: [] as TabState[],
  activeTabId: null as string | null,
  selection: null as SelectionEvent | null,
  selectionRect: null as SelectionRect | null,
  visualAnnotation: EMPTY_VISUAL_ANNOTATION_STATE,
  htmlPreviewViewportMode: 'desktop' as Extract<
    VisualAnnotationViewportMode,
    'desktop' | 'tablet' | 'mobile'
  >,
  htmlPreviewCompareMode: false,
  consoleBuffer: [] as ConsoleEntry[],
  pickModeActive: false,
  lastSelection: null as SelectionSelectInput | null,
  pendingWrites: [] as WriteProposal[],
};

// Closure-scoped rAF throttle for updateStreamingHtml (IMPL-034 + R1).
// Coalesces rapid input_json_delta
// partials into a single set() per animation frame so React 19 commits the
// HtmlPreview iframe once per frame instead of once per byte.
//
// R1 (CODE_REVIEW): keyed PER toolId so two concurrent canvas-html tool calls
// never collapse to single-flight. A single shared rAF drains the whole map in
// one set() — each [toolId, html] entry targets the tab whose streamingToolId
// matches; tabs with no matching toolId are untouched.
const pendingHtmlByTool = new Map<string, string>();
let htmlRafId: number | null = null;

// Module-scoped monotonic ordinal ceiling (Track C1 — Risk: ordinal reuse).
// createCanvas assigns `highestOrdinalSeen + 1` and NEVER reuses an ordinal even
// after the highest canvas is removed. Bumped whenever a canvas with a higher
// ordinal is created or loaded; reset to 0 on store reset / fresh session.
let highestOrdinalSeen = 0;

/** Record the max ordinal observed so future createCanvas calls stay monotonic. */
function noteOrdinals(canvases: CanvasInstance[]): void {
  for (const c of canvases) {
    if (c.ordinal > highestOrdinalSeen) highestOrdinalSeen = c.ordinal;
  }
}

function generateVisualAnnotationId(): string {
  return `annotation-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function ensureVisualAnnotationDraft(
  state: Extract<VisualAnnotationModeState, { status: 'active' }>,
  patch: Partial<VisualAnnotationDraft>,
): VisualAnnotationDraft {
  const base =
    state.draft ??
    ({
      id: generateVisualAnnotationId(),
      surface: state.surface,
      viewportMode: state.viewportMode,
      markKind: state.markKind,
      intent: state.intent,
      createdAt: new Date().toISOString(),
    } satisfies VisualAnnotationDraft);

  return {
    ...base,
    markKind: state.markKind,
    intent: state.intent,
    ...patch,
  };
}

function screenshotForCanvasSnapshot(
  screenshot: VisualAnnotationScreenshot | undefined,
): Omit<VisualAnnotationScreenshot, 'dataUrl'> | undefined {
  if (!screenshot) return undefined;
  const { dataUrl: _dataUrl, ...metadata } = screenshot;
  return metadata;
}

export const useCanvasStore = create<CanvasStore>((set, get) => ({
  // Initial state
  ...initialCanvasState,
  editorRef: { current: null },

  // Selection actions
  setSelection: (selection, rect) => set({ selection, selectionRect: rect }),
  clearSelection: () => set({ selection: null, selectionRect: null }),

  // DevTools console relay actions (IMPL-024)
  appendConsoleEntry: (entry) =>
    set((state) => {
      const next = [...state.consoleBuffer, entry];
      // LRU cap: when the 501st entry arrives, drop the oldest so the buffer
      // never exceeds MAX_CONSOLE_ENTRIES (slice keeps the newest 500).
      return {
        consoleBuffer:
          next.length > MAX_CONSOLE_ENTRIES ? next.slice(next.length - MAX_CONSOLE_ENTRIES) : next,
      };
    }),
  clearConsoleBuffer: () => set({ consoleBuffer: [] }),

  // Visual annotation mode actions (T1)
  enterVisualAnnotationMode: (input = {}) => {
    let didEnter = false;

    set((state) => {
      const result = resolveVisualAnnotationSurface({
        mode: state.mode,
        activeFile: state.activeFile,
        activeTabId: state.activeTabId,
        openTabs: state.openTabs,
      });

      if (!result.surface) {
        return {
          visualAnnotation: {
            status: 'idle',
            unavailableReason: result.unavailableReason,
          },
          pickModeActive: false,
        };
      }

      didEnter = true;
      const markKind = input.markKind ?? 'box';
      const viewportMode =
        input.viewportMode ??
        (result.surface.kind === 'htmlpreview' ? state.htmlPreviewViewportMode : 'desktop');
      return {
        visualAnnotation: {
          status: 'active',
          surface: result.surface,
          viewportMode,
          markKind,
          intent: input.intent ?? 'stage',
          ...(input.screenshot ? { screenshot: input.screenshot } : {}),
          draft: null,
          startedAt: new Date().toISOString(),
        },
        selection: null,
        selectionRect: null,
        lastSelection: null,
        pickModeActive: result.surface.kind === 'htmlpreview' && markKind === 'selector',
      };
    });

    return didEnter;
  },
  exitVisualAnnotationMode: () =>
    set({
      visualAnnotation: EMPTY_VISUAL_ANNOTATION_STATE,
      pickModeActive: false,
    }),
  setVisualAnnotationMarkKind: (markKind) =>
    set((state) => {
      if (state.visualAnnotation.status !== 'active') return {};
      return {
        visualAnnotation: {
          ...state.visualAnnotation,
          markKind,
          draft: state.visualAnnotation.draft
            ? { ...state.visualAnnotation.draft, markKind }
            : null,
        },
        pickModeActive:
          state.visualAnnotation.surface.kind === 'htmlpreview' && markKind === 'selector',
      };
    }),
  setVisualAnnotationIntent: (intent) =>
    set((state) => {
      if (state.visualAnnotation.status !== 'active') return {};
      return {
        visualAnnotation: {
          ...state.visualAnnotation,
          intent,
          draft: state.visualAnnotation.draft ? { ...state.visualAnnotation.draft, intent } : null,
        },
      };
    }),
  setVisualAnnotationNote: (note) =>
    set((state) => {
      if (state.visualAnnotation.status !== 'active') return {};

      return {
        visualAnnotation: {
          ...state.visualAnnotation,
          draft: ensureVisualAnnotationDraft(state.visualAnnotation, { note }),
        },
      };
    }),
  setVisualAnnotationGeometry: (geometry) =>
    set((state) => {
      if (state.visualAnnotation.status !== 'active') return {};
      return {
        visualAnnotation: {
          ...state.visualAnnotation,
          draft: ensureVisualAnnotationDraft(state.visualAnnotation, {
            geometry,
          }),
        },
      };
    }),
  setVisualAnnotationScreenshot: (screenshot) =>
    set((state) => {
      if (state.visualAnnotation.status !== 'active') return {};
      return {
        visualAnnotation: {
          ...state.visualAnnotation,
          screenshot,
          draft: ensureVisualAnnotationDraft(state.visualAnnotation, {
            screenshot,
          }),
        },
      };
    }),
  setVisualAnnotationDomTarget: (domTarget) =>
    set((state) => {
      if (state.visualAnnotation.status !== 'active') return {};
      return {
        visualAnnotation: {
          ...state.visualAnnotation,
          draft: ensureVisualAnnotationDraft(state.visualAnnotation, {
            domTarget,
          }),
        },
      };
    }),
  setHtmlPreviewViewportMode: (viewportMode) =>
    set((state) => ({
      htmlPreviewViewportMode: viewportMode,
      visualAnnotation:
        state.visualAnnotation.status === 'active' &&
        state.visualAnnotation.surface.kind === 'htmlpreview'
          ? {
              ...state.visualAnnotation,
              viewportMode,
              draft: state.visualAnnotation.draft
                ? { ...state.visualAnnotation.draft, viewportMode }
                : null,
            }
          : state.visualAnnotation,
    })),
  setHtmlPreviewCompareMode: (active) => set({ htmlPreviewCompareMode: active }),

  // Visual editor — element-pick mode actions (IMPL-025)
  togglePickMode: () => {
    const { pickModeActive, setPickMode } = get();
    setPickMode(!pickModeActive);
  },
  setPickMode: (active) => {
    if (!active) {
      set((state) => ({
        pickModeActive: false,
        visualAnnotation:
          state.visualAnnotation.status === 'active' &&
          state.visualAnnotation.markKind === 'selector'
            ? EMPTY_VISUAL_ANNOTATION_STATE
            : state.visualAnnotation,
      }));
      return;
    }

    get().enterVisualAnnotationMode({
      markKind: 'selector',
      intent: 'stage',
    });
  },
  // Record a forwarded DOM selection. Auto-disables pick mode so each arm
  // captures exactly one element (the iframe pick script also auto-disables on
  // its side — this is the parent-side mirror so the toolbar/button reflect the
  // freeze immediately and a refresh doesn't re-arm).
  recordSelection: (payload) =>
    set((state) => {
      const patch: Partial<CanvasStore> = {
        lastSelection: payload,
        pickModeActive: false,
      };

      if (
        state.visualAnnotation.status === 'active' &&
        state.visualAnnotation.surface.kind === 'htmlpreview' &&
        state.visualAnnotation.markKind === 'selector'
      ) {
        const domTarget: VisualAnnotationDomTarget = {
          selector: payload.selector,
          ...(payload.textContent ? { text: payload.textContent } : {}),
          ...(payload.dataAttrs ? { attributes: payload.dataAttrs } : {}),
        };
        patch.visualAnnotation = {
          ...state.visualAnnotation,
          draft: ensureVisualAnnotationDraft(state.visualAnnotation, {
            domTarget,
          }),
        };
      }

      return patch;
    }),
  // IMPL-026: drop the captured element pick once it has been folded into a
  // chat message (consumed) or dismissed by the user via CanvasSelectionChip.
  clearLastSelection: () => set({ lastSelection: null }),

  // Vault-write proposal actions (IMPL-028 — AI-WITH-YOU rule #7).
  // enqueueWriteProposal stages a proposal and NEVER writes; applyProposal is the
  // ONLY write path and runs only on the user's explicit Apply click.
  enqueueWriteProposal: ({ path, contents, summary }) => {
    const proposalId = generateProposalId();
    const proposal: WriteProposal = {
      proposalId,
      path,
      contents,
      ...(summary !== undefined ? { summary } : {}),
      createdAt: Date.now(),
      status: 'pending',
      // Provenance (Track C3): capture the active conversation so the panel can
      // show where the proposal came from.
      conversationId: useCanvasStore.getState().conversationId,
    };
    set((state) => ({ pendingWrites: [...state.pendingWrites, proposal] }));
    // Discoverability (Track C3): surface the proposal in the canvas Diff/Approval
    // panel. `openToolPanel('diff')` dedups — it reuses an existing diff tab (or
    // creates one in the active canvas) and makes it active, so the queued write
    // becomes visible without an extra UI step. This is a subtle affordance, not
    // an auto-apply: it only OPENS the review surface; the user still owns the
    // Approve / Reject / Request-changes move.
    useCanvasStore.getState().openToolPanel('diff');
    return proposalId;
  },
  applyProposal: async (proposalId) => {
    const proposal = useCanvasStore
      .getState()
      .pendingWrites.find((p) => p.proposalId === proposalId);
    if (!proposal) return false;
    // The ONLY write path — gated behind the user's explicit Apply click.
    // Resolve the vault-relative path against the active vault root, then write
    // via the existing plugin-fs seam (file-io.ts::writeCanvasFile).
    const absolutePath = resolveVaultPath(proposal.path);
    await writeCanvasFile(absolutePath, proposal.contents);
    set((state) => ({
      pendingWrites: state.pendingWrites.filter((p) => p.proposalId !== proposalId),
    }));
    return true;
  },
  editProposal: (proposalId, patch) =>
    set((state) => ({
      pendingWrites: state.pendingWrites.map((p) =>
        p.proposalId === proposalId
          ? {
              ...p,
              ...(patch.contents !== undefined ? { contents: patch.contents } : {}),
              ...(patch.summary !== undefined ? { summary: patch.summary } : {}),
              // An edit revises the proposal — clear any prior change-request flag
              // and return it to the pending state so the user re-owns the Approve
              // move on the updated contents.
              ...(patch.contents !== undefined
                ? { status: 'pending' as const, changeRequest: undefined }
                : {}),
            }
          : p,
      ),
    })),
  discardProposal: (proposalId) =>
    set((state) => ({
      pendingWrites: state.pendingWrites.filter((p) => p.proposalId !== proposalId),
    })),
  // Track C3 — the third AI-WITH-YOU action. Flags the proposal as
  // `changes-requested` (with optional feedback) WITHOUT writing or discarding;
  // it stays in the queue so the user keeps ownership and the agent can revise.
  requestChangesProposal: (proposalId, feedback) =>
    set((state) => ({
      pendingWrites: state.pendingWrites.map((p) =>
        p.proposalId === proposalId
          ? {
              ...p,
              status: 'changes-requested' as const,
              ...(feedback !== undefined && feedback.trim() !== ''
                ? { changeRequest: feedback.trim() }
                : {}),
            }
          : p,
      ),
    })),

  // Session scoping actions
  setConversationId: (id) => set({ conversationId: id }),

  // Legacy actions
  openCanvas: () => set({ isCanvasOpen: true }),
  closeCanvas: () => set({ isCanvasOpen: false, isCanvasFullscreen: false }),
  toggleCanvas: () => set((state) => ({ isCanvasOpen: !state.isCanvasOpen })),

  // File actions
  openFile: (filePath, mode) => {
    // Resolve relative paths (e.g. "Inbox/pi-release-notes.md" from Pi's Write tool)
    // against vault root so downstream Tauri invokes receive an absolute path.
    // Tauri's fs:allow-stat scope is declared with absolute paths; a bare
    // relative path produces a "forbidden path" error even when the file exists.
    filePath = resolveVaultPath(filePath);
    const fileName = extractFileName(filePath);
    const extension = extractExtension(fileName);
    const effectiveMode = mediaModeForExtension(extension) ?? mode;

    set((state) => {
      // Check if file is already open in a tab (read from the active-canvas mirror)
      const existingTab = state.openTabs.find((t) => t.filePath === filePath);
      if (existingTab) {
        const openTabs =
          existingTab.mode === effectiveMode
            ? state.openTabs
            : state.openTabs.map((tab) =>
                tab.id === existingTab.id ? { ...tab, mode: effectiveMode } : tab,
              );
        return {
          isCanvasOpen: true,
          ...updateActiveCanvas(state, {
            mode: effectiveMode,
            activeFile: { filePath, fileName, extension },
            activeTabId: existingTab.id,
            openTabs,
            isDirty: false,
            lastSaved: null,
            editorContent: null,
            pendingSetContent: null,
          }),
        };
      }

      // Create new tab
      const newTab: TabState = {
        id: generateTabId(),
        filePath,
        fileName,
        extension,
        mode: effectiveMode,
        isDirty: false,
        htmlContent: null,
        htmlStreaming: false,
        htmlStreamingContent: null,
        streamingToolId: null,
      };

      let newTabs = [...state.openTabs, newTab];

      // Enforce max tabs — evict oldest non-dirty tab
      if (newTabs.length > MAX_TABS) {
        const evictIdx = newTabs.findIndex((t) => !t.isDirty && t.id !== newTab.id);
        if (evictIdx !== -1) {
          newTabs = [...newTabs.slice(0, evictIdx), ...newTabs.slice(evictIdx + 1)];
        }
      }

      return {
        isCanvasOpen: true,
        ...updateActiveCanvas(state, {
          mode: effectiveMode,
          activeFile: { filePath, fileName, extension },
          activeTabId: newTab.id,
          openTabs: newTabs,
          isDirty: false,
          lastSaved: null,
          editorContent: null,
          pendingSetContent: null,
        }),
      };
    });
  },

  closeFile: () => {
    // Clear editor ref — editor is about to unmount
    const store = useCanvasStore.getState();
    store.editorRef.current = null;

    const { activeTabId, openTabs } = store;
    if (activeTabId) {
      const tabIdx = openTabs.findIndex((t) => t.id === activeTabId);
      const remainingTabs = openTabs.filter((t) => t.id !== activeTabId);

      if (remainingTabs.length === 0) {
        // Last tab — close canvas entirely (mirror cleared via updateActiveCanvas)
        set((state) => ({
          isCanvasOpen: false,
          isCanvasFullscreen: false,
          ...updateActiveCanvas(state, {
            mode: null,
            activeFile: null,
            isDirty: false,
            lastSaved: null,
            editorContent: null,
            pendingSetContent: null,
            openTabs: [],
            activeTabId: null,
          }),
        }));
      } else {
        // Switch to adjacent tab
        const newActiveIdx = Math.min(tabIdx, remainingTabs.length - 1);
        const newActive = remainingTabs[newActiveIdx];
        set((state) =>
          updateActiveCanvas(state, {
            openTabs: remainingTabs,
            activeTabId: newActive.id,
            activeFile: {
              filePath: newActive.filePath,
              fileName: newActive.fileName,
              extension: newActive.extension,
            },
            mode: newActive.mode,
            isDirty: false,
            lastSaved: null,
            editorContent: null,
            pendingSetContent: null,
          }),
        );
      }
    } else {
      // No active tab — legacy behavior (clear the mirror)
      set((state) => ({
        isCanvasOpen: false,
        isCanvasFullscreen: false,
        ...updateActiveCanvas(state, {
          mode: null,
          activeFile: null,
          isDirty: false,
          lastSaved: null,
          editorContent: null,
          pendingSetContent: null,
        }),
      }));
    }
  },

  setDirty: (dirty) => set((state) => updateActiveCanvas(state, { isDirty: dirty })),

  setEditorContent: (content) =>
    set((state) => updateActiveCanvas(state, { editorContent: content })),

  markSaved: () =>
    set((state) =>
      updateActiveCanvas(state, {
        isDirty: false,
        lastSaved: new Date().toISOString(),
      }),
    ),

  // Tab actions
  removeTab: (tabId) => {
    set((state) => {
      const tabIdx = state.openTabs.findIndex((t) => t.id === tabId);
      if (tabIdx === -1) return state;

      const remainingTabs = state.openTabs.filter((t) => t.id !== tabId);

      if (remainingTabs.length === 0) {
        // Clear editor ref
        useCanvasStore.getState().editorRef.current = null;
        return {
          isCanvasOpen: false,
          isCanvasFullscreen: false,
          ...updateActiveCanvas(state, {
            openTabs: [],
            activeTabId: null,
            mode: null,
            activeFile: null,
            isDirty: false,
            lastSaved: null,
            editorContent: null,
            pendingSetContent: null,
          }),
        };
      }

      // If removing the active tab, switch to adjacent
      if (state.activeTabId === tabId) {
        const newActiveIdx = Math.min(tabIdx, remainingTabs.length - 1);
        const newActive = remainingTabs[newActiveIdx];
        return updateActiveCanvas(state, {
          openTabs: remainingTabs,
          activeTabId: newActive.id,
          activeFile: {
            filePath: newActive.filePath,
            fileName: newActive.fileName,
            extension: newActive.extension,
          },
          mode: newActive.mode,
        });
      }

      return updateActiveCanvas(state, { openTabs: remainingTabs });
    });
  },

  switchTab: (tabId) => {
    set((state) => {
      const tab = state.openTabs.find((t) => t.id === tabId);
      if (!tab) return state;
      return updateActiveCanvas(state, {
        activeTabId: tabId,
        activeFile: {
          filePath: tab.filePath,
          fileName: tab.fileName,
          extension: tab.extension,
        },
        mode: tab.mode,
      });
    });
  },

  setTabDirty: (tabId, dirty) => {
    set((state) => {
      const tab = state.openTabs.find((t) => t.id === tabId);
      if (!tab || tab.isDirty === dirty) return state;
      return updateActiveCanvas(state, {
        openTabs: state.openTabs.map((t) => (t.id === tabId ? { ...t, isDirty: dirty } : t)),
      });
    });
  },

  // Tool-panel tabs (Track C2) — adds a typed functional-panel tab to the ACTIVE
  // canvas, mirroring openFile/openBuffer's chokepoint discipline. The panel has
  // no backing file, so it gets a buffer:// filePath sentinel + a synthetic mode
  // ('fallback' — CanvasPanel branches on tab.kind before mode, so the mode is
  // inert for tool-panel tabs). Dedup: if a tool-panel of the same type already
  // exists in the active canvas, switch to it instead of opening a duplicate.
  openToolPanel: (type, opts) => {
    set((state) => {
      // Dedup within the active canvas: reuse an existing panel of this type.
      // C4: when a pinnedRunId is supplied, re-seed the existing tab's pin so
      // re-opening the panel pinned to a different run updates the selection.
      const existing = state.openTabs.find(
        (t) => t.kind === 'tool-panel' && t.toolPanelType === type,
      );
      if (existing) {
        const updatedTabs =
          opts?.pinnedRunId !== undefined
            ? state.openTabs.map((t) =>
                t.id === existing.id ? { ...t, pinnedRunId: opts.pinnedRunId } : t,
              )
            : state.openTabs;
        return {
          isCanvasOpen: true,
          ...updateActiveCanvas(state, {
            mode: existing.mode,
            openTabs: updatedTabs,
            activeTabId: existing.id,
            activeFile: {
              filePath: existing.filePath,
              fileName: existing.fileName,
              extension: existing.extension,
            },
          }),
        };
      }

      const tabId = generateTabId();
      const fileName = opts?.title ?? TOOL_PANEL_LABELS[type];
      const newTab: TabState = {
        id: tabId,
        kind: 'tool-panel',
        toolPanelType: type,
        // C4: pin the run this panel opens on (undefined for the aggregate rail).
        pinnedRunId: opts?.pinnedRunId,
        filePath: `${BUFFER_PREFIX}tool-panel-${type}-${tabId}`,
        fileName,
        extension: '',
        // Inert for tool-panel tabs (CanvasPanel checks tab.kind first), but a
        // non-null mode keeps the mirror shape consistent with artifact tabs.
        mode: 'fallback',
        isDirty: false,
        htmlContent: null,
        htmlStreaming: false,
        htmlStreamingContent: null,
        streamingToolId: null,
      };

      let newTabs = [...state.openTabs, newTab];

      // Enforce max tabs — evict oldest non-dirty tab (matches openFile/openBuffer).
      if (newTabs.length > MAX_TABS) {
        const evictIdx = newTabs.findIndex((t) => !t.isDirty && t.id !== newTab.id);
        if (evictIdx !== -1) {
          newTabs = [...newTabs.slice(0, evictIdx), ...newTabs.slice(evictIdx + 1)];
        }
      }

      return {
        isCanvasOpen: true,
        ...updateActiveCanvas(state, {
          mode: newTab.mode,
          openTabs: newTabs,
          activeTabId: newTab.id,
          activeFile: {
            filePath: newTab.filePath,
            fileName: newTab.fileName,
            extension: newTab.extension,
          },
          isDirty: false,
          lastSaved: null,
          editorContent: null,
          pendingSetContent: null,
        }),
      };
    });
  },

  // Spreadsheet actions
  setWorkbookData: (data) => set((state) => updateActiveCanvas(state, { workbookData: data })),

  // Fullscreen actions
  toggleCanvasFullscreen: () => set((state) => ({ isCanvasFullscreen: !state.isCanvasFullscreen })),

  // Buffer mode — open canvas with in-memory content, no backing file
  openBuffer: (mode, title) => {
    const fileName = title ?? 'Untitled';
    const extension = mode === 'document' ? 'md' : '';
    const tabId = generateTabId();
    const bufferId = `${BUFFER_PREFIX}${tabId}`;

    set((state) => {
      const newTab: TabState = {
        id: tabId,
        filePath: bufferId,
        fileName,
        extension,
        mode,
        isDirty: false,
        htmlContent: null,
        htmlStreaming: false,
        htmlStreamingContent: null,
        streamingToolId: null,
      };

      let newTabs = [...state.openTabs, newTab];
      if (newTabs.length > MAX_TABS) {
        const evictIdx = newTabs.findIndex((t) => !t.isDirty && t.id !== newTab.id);
        if (evictIdx !== -1) {
          newTabs = [...newTabs.slice(0, evictIdx), ...newTabs.slice(evictIdx + 1)];
        }
      }

      return {
        isCanvasOpen: true,
        ...updateActiveCanvas(state, {
          mode,
          activeFile: { filePath: bufferId, fileName, extension },
          activeTabId: newTab.id,
          openTabs: newTabs,
          isDirty: false,
          lastSaved: null,
          editorContent: null,
          pendingSetContent: null,
        }),
      };
    });
  },

  // HTML artifact actions
  // Per-tab (IMPL-007): write the active tab's htmlContent rather than a
  // single global field, so multiple open artifacts don't clobber each other.
  setHtmlContent: (html) => {
    set((state) => {
      if (!state.activeTabId) return state;
      return updateActiveCanvas(state, {
        openTabs: state.openTabs.map((t) =>
          t.id === state.activeTabId ? { ...t, htmlContent: html } : t,
        ),
      });
    });
  },
  openHtmlArtifact: (html, title) => {
    const tabId = generateTabId();
    set((state) => {
      // Each artifact gets its own buffer-backed tab carrying its own HTML,
      // so opening a 2nd artifact no longer wipes the 1st.
      const newTab: TabState = {
        id: tabId,
        filePath: `${BUFFER_PREFIX}html-artifact-${tabId}`,
        fileName: title ?? 'HTML Artifact',
        extension: 'html',
        mode: 'htmlpreview',
        isDirty: false,
        htmlContent: html,
        htmlStreaming: false,
        htmlStreamingContent: null,
        streamingToolId: null,
      };

      let newTabs = [...state.openTabs, newTab];

      // Enforce max tabs — evict oldest non-dirty tab (matches openFile/openBuffer)
      if (newTabs.length > MAX_TABS) {
        const evictIdx = newTabs.findIndex((t) => !t.isDirty && t.id !== newTab.id);
        if (evictIdx !== -1) {
          newTabs = [...newTabs.slice(0, evictIdx), ...newTabs.slice(evictIdx + 1)];
        }
      }

      return {
        isCanvasOpen: true,
        ...updateActiveCanvas(state, {
          mode: 'htmlpreview',
          openTabs: newTabs,
          activeTabId: newTab.id,
          activeFile: {
            filePath: newTab.filePath,
            fileName: newTab.fileName,
            extension: 'html',
          },
          isDirty: false,
          lastSaved: null,
          editorContent: null,
          pendingSetContent: null,
        }),
      };
    });
  },

  // HTML streaming actions (IMPL-013 sink, activated by IMPL-034)
  //
  // `beginHtmlStream` opens (or reuses) the destination tab up front; the
  // rAF-throttled `updateStreamingHtml` mutates that streaming tab once per
  // animation frame; `finalizeStreamingHtmlForTool` commits the authoritative
  // final html onto the SAME tab. `finalizeStreamingHtml` (active-tab) is kept
  // for back-compat with the original IMPL-013 contract.

  // Open-or-reuse the streaming destination tab before partials arrive.
  // Reuses an existing tab already tagged with this toolId (idempotent re-arm),
  // otherwise creates a fresh empty htmlpreview artifact tab — mirroring the
  // tab-creation logic in openHtmlArtifact (buffer-backed path, MAX_TABS evict)
  // but with empty content + the streaming flags set.
  beginHtmlStream: (toolId, title) => {
    set((state) => {
      // Idempotent: if a tab already carries this toolId, just (re)activate it.
      const existing = state.openTabs.find((t) => t.streamingToolId === toolId);
      if (existing) {
        return {
          isCanvasOpen: true,
          ...updateActiveCanvas(state, {
            mode: 'htmlpreview',
            activeTabId: existing.id,
            activeFile: {
              filePath: existing.filePath,
              fileName: existing.fileName,
              extension: existing.extension || 'html',
            },
            openTabs: state.openTabs.map((t) =>
              t.id === existing.id ? { ...t, htmlStreaming: true, htmlStreamingContent: null } : t,
            ),
          }),
        };
      }

      const tabId = generateTabId();
      const newTab: TabState = {
        id: tabId,
        filePath: `${BUFFER_PREFIX}html-artifact-${tabId}`,
        fileName: title ?? 'HTML Artifact',
        extension: 'html',
        mode: 'htmlpreview',
        isDirty: false,
        htmlContent: null,
        htmlStreaming: true,
        htmlStreamingContent: null,
        streamingToolId: toolId,
      };

      let newTabs = [...state.openTabs, newTab];

      // Enforce max tabs — evict oldest non-dirty tab (matches openHtmlArtifact)
      if (newTabs.length > MAX_TABS) {
        const evictIdx = newTabs.findIndex((t) => !t.isDirty && t.id !== newTab.id);
        if (evictIdx !== -1) {
          newTabs = [...newTabs.slice(0, evictIdx), ...newTabs.slice(evictIdx + 1)];
        }
      }

      return {
        isCanvasOpen: true,
        ...updateActiveCanvas(state, {
          mode: 'htmlpreview',
          openTabs: newTabs,
          activeTabId: newTab.id,
          activeFile: {
            filePath: newTab.filePath,
            fileName: newTab.fileName,
            extension: 'html',
          },
          isDirty: false,
          lastSaved: null,
          editorContent: null,
          pendingSetContent: null,
        }),
      };
    });
  },

  // rAF-throttled per-toolId partial-stream sink (R1; mirrors updateStreamingSpec
  // for the throttle shape). Each call records the latest html for `toolId` in
  // pendingHtmlByTool, then schedules a SINGLE shared rAF that drains the whole
  // map in one set(): each [toolId, html] entry mutates the tab whose
  // `streamingToolId === toolId` (tabs with no matching toolId are untouched).
  // No active-tab fallback — the toolId is authoritative, so a write for a tool
  // with no matching tab simply no-ops.
  updateStreamingHtml: (toolId, html) => {
    pendingHtmlByTool.set(toolId, html);
    if (!htmlRafId) {
      htmlRafId = requestAnimationFrame(() => {
        htmlRafId = null;
        if (pendingHtmlByTool.size === 0) return;
        // Snapshot then clear the buffer BEFORE the set() so a write scheduled
        // during the drain queues a fresh frame instead of being lost.
        const drain = new Map(pendingHtmlByTool);
        pendingHtmlByTool.clear();
        set((state) =>
          updateActiveCanvas(state, {
            openTabs: state.openTabs.map((t) => {
              const next = t.streamingToolId != null ? drain.get(t.streamingToolId) : undefined;
              return next !== undefined
                ? { ...t, htmlStreaming: true, htmlStreamingContent: next }
                : t;
            }),
          }),
        );
      });
    }
  },

  // Abort an in-flight HTML stream (R2). Commits the partial as htmlContent and
  // clears all streaming flags so a cancelled/errored html tool never wedges its
  // tab at htmlStreaming:true. With a toolId, aborts only that tab; without one,
  // aborts every streaming tab. Cancels the shared rAF + drops pending writes.
  abortStreamingHtml: (toolId) => {
    if (htmlRafId) {
      cancelAnimationFrame(htmlRafId);
      htmlRafId = null;
    }
    if (toolId !== undefined) {
      pendingHtmlByTool.delete(toolId);
    } else {
      pendingHtmlByTool.clear();
    }
    set((state) => {
      const matches = (t: TabState): boolean =>
        toolId !== undefined ? t.streamingToolId === toolId : t.streamingToolId != null;
      // No-op when no streaming tab matches.
      if (!state.openTabs.some(matches)) return state;
      return updateActiveCanvas(state, {
        openTabs: state.openTabs.map((t) =>
          matches(t)
            ? {
                ...t,
                // Best-effort: keep whatever partial was streamed so far.
                htmlContent: t.htmlStreamingContent ?? t.htmlContent,
                htmlStreaming: false,
                htmlStreamingContent: null,
                streamingToolId: null,
              }
            : t,
        ),
      });
    });
  },

  // Back-compat (IMPL-013): "clear everything / active tab" variant. Commits the
  // final html onto the ACTIVE tab + clears flags, cancels the shared rAF, and
  // drops ALL pending per-toolId writes (this is the wholesale-clear path).
  finalizeStreamingHtml: (html) => {
    if (htmlRafId) {
      cancelAnimationFrame(htmlRafId);
      htmlRafId = null;
    }
    pendingHtmlByTool.clear();
    set((state) => {
      if (!state.activeTabId) return state;
      return updateActiveCanvas(state, {
        openTabs: state.openTabs.map((t) =>
          t.id === state.activeTabId
            ? {
                ...t,
                htmlContent: html,
                htmlStreaming: false,
                htmlStreamingContent: null,
                streamingToolId: null,
              }
            : t,
        ),
      });
    });
  },

  // Tool-correlated finalize (IMPL-034): commit final html onto the SAME tab the
  // stream opened (keyed by streamingToolId), clear all streaming state. R1: drop
  // ONLY this tool's pending write — do NOT cancel the shared rAF (other tools
  // may still have pending writes; the drain no-ops for an already-finalized tab
  // because its streamingToolId is now null). No-op when no tab carries toolId.
  finalizeStreamingHtmlForTool: (toolId, html) => {
    pendingHtmlByTool.delete(toolId);
    set((state) => {
      const target = state.openTabs.find((t) => t.streamingToolId === toolId);
      if (!target) return state;
      return updateActiveCanvas(state, {
        openTabs: state.openTabs.map((t) =>
          t.id === target.id
            ? {
                ...t,
                htmlContent: html,
                htmlStreaming: false,
                htmlStreamingContent: null,
                streamingToolId: null,
              }
            : t,
        ),
      });
    });
  },

  // set_content bridge actions
  setPendingSetContent: (content, format) =>
    set((state) =>
      updateActiveCanvas(state, {
        pendingSetContent: {
          content,
          format:
            format && (VALID_FORMATS as readonly string[]).includes(format)
              ? (format as ValidFormat)
              : undefined,
        },
      }),
    ),
  clearPendingSetContent: () =>
    set((state) => updateActiveCanvas(state, { pendingSetContent: null })),

  // ── Snapshot selector (IMPL-002c) ──────────────────────────────────
  // Single canonical read of the live canvas state for the
  // mcp__canvas__canvas_snapshot tool's frontend bridge. Reads via getState()
  // (same pattern as reset/closeFile) — no `get` param needed on the store
  // factory. Maps each open TabState into the structured CanvasSnapshotTab shape:
  // htmlContentLength is derived from the tab's htmlContent length (0 when null).
  // dimensions/scrollPosition are reported as null — the store cannot measure the
  // DOM; the frontend bridge fills them from the live canvas element.
  getCanvasSnapshot: (): CanvasSnapshot => {
    const state = useCanvasStore.getState();
    const { openTabs, activeTabId } = state;
    const tabs: CanvasSnapshotTab[] = openTabs.map((t) => ({
      id: t.id,
      mode: t.mode,
      filePath: t.filePath,
      contentType: t.extension ? t.extension : null,
      htmlContentLength: t.htmlContent ? t.htmlContent.length : 0,
    }));
    const annotationScreenshot =
      state.visualAnnotation.status === 'active'
        ? screenshotForCanvasSnapshot(
            state.visualAnnotation.draft?.screenshot ?? state.visualAnnotation.screenshot,
          )
        : undefined;
    return {
      tabs,
      activeTabId,
      visualAnnotation:
        state.visualAnnotation.status === 'active'
          ? {
              status: 'active',
              surface: state.visualAnnotation.surface,
              viewportMode: state.visualAnnotation.viewportMode,
              markKind: state.visualAnnotation.markKind,
              intent: state.visualAnnotation.intent,
              hasDraft: Boolean(state.visualAnnotation.draft),
              hasGeometry: Boolean(state.visualAnnotation.draft?.geometry),
              hasNote: Boolean(state.visualAnnotation.draft?.note?.trim()),
              hasDomTarget: Boolean(state.visualAnnotation.draft?.domTarget),
              hasScreenshot: Boolean(annotationScreenshot),
              ...(state.visualAnnotation.draft?.geometry
                ? { geometry: state.visualAnnotation.draft.geometry }
                : {}),
              ...(state.visualAnnotation.draft?.domTarget
                ? { domTarget: state.visualAnnotation.draft.domTarget }
                : {}),
              ...(annotationScreenshot ? { screenshot: annotationScreenshot } : {}),
            }
          : {
              status: 'idle',
              ...(state.visualAnnotation.unavailableReason
                ? { unavailableReason: state.visualAnnotation.unavailableReason }
                : {}),
            },
      dimensions: null,
      scrollPosition: null,
    };
  },

  // ── Multi-canvas actions (Track C1, 2026-06-01) ────────────────────

  // Append a fresh empty canvas, make it active, return its id. The current
  // active canvas's mirror is first flushed back into canvases[] (via
  // ensureActiveCanvas, which also lazily synthesizes Canvas 1 from a fresh /
  // test-reset store) so its tabs are preserved before we switch away. The new
  // canvas's empty mirror is projected, leaving the canvas OPEN (the pill UX
  // expects a blank canvas the user can immediately open a file into).
  createCanvas: () => {
    const newId = generateCanvasId();
    set((state) => {
      // Flush the live mirror back into the active instance so switching away
      // doesn't lose tabs written via a raw setState.
      const { canvases: synced, activeCanvasId } = ensureActiveCanvas(state);
      const withMirror = synced.map((c) =>
        c.id === activeCanvasId ? instanceFromMirror(state, c.id, c.ordinal) : c,
      );
      // Monotonic ordinal — uses the all-time ceiling so an ordinal is NEVER
      // reused after the highest-numbered canvas is removed (Risk: ordinal reuse).
      noteOrdinals(withMirror);
      highestOrdinalSeen += 1;
      const newCanvas: CanvasInstance = {
        id: newId,
        ordinal: highestOrdinalSeen,
        openTabs: [],
        activeTabId: null,
        mode: null,
        activeFile: null,
        isDirty: false,
        lastSaved: null,
        editorContent: null,
        pendingSetContent: null,
        workbookData: null,
      };
      const canvases = [...withMirror, newCanvas];
      return {
        isCanvasOpen: true,
        canvases,
        activeCanvasId: newId,
        ...mirrorOf(canvases, newId),
      };
    });
    return newId;
  },

  // Track C4 — the per-run-canvas seam. Create a fresh numbered canvas, then
  // open the background-tasks tool-panel in it seeded with `runId`. Composes the
  // two existing chokepoint actions (createCanvas + openToolPanel), so the
  // mirror invariant + dedup all hold for free. Returns the new canvas id.
  pinRunToNewCanvas: (runId): string => {
    const store = useCanvasStore.getState();
    const canvasId: string = store.createCanvas();
    store.openToolPanel('background-tasks', { pinnedRunId: runId });
    return canvasId;
  },

  // Make the given canvas active and re-project its tab set into the mirror.
  // Flushes the outgoing canvas's mirror first (preserve-on-switch). No-op when
  // the id is unknown or already active.
  switchCanvas: (canvasId) => {
    set((state) => {
      const { canvases: synced, activeCanvasId } = ensureActiveCanvas(state);
      if (canvasId === activeCanvasId) return state;
      if (!synced.some((c) => c.id === canvasId)) return state;
      const canvases = synced.map((c) =>
        c.id === activeCanvasId ? instanceFromMirror(state, c.id, c.ordinal) : c,
      );
      return {
        // A canvas with content is open; an empty one is still open (the user
        // explicitly switched to it).
        isCanvasOpen: true,
        canvases,
        activeCanvasId: canvasId,
        ...mirrorOf(canvases, canvasId),
      };
    });
  },

  // Remove a canvas (NOT closeCanvas — that's the visibility toggle). Removing
  // the active canvas hands off to an adjacent one; removing the last canvas
  // empties the mirror and closes the canvas. No-op when the id is unknown.
  removeCanvas: (canvasId) => {
    set((state) => {
      const { canvases: synced, activeCanvasId } = ensureActiveCanvas(state);
      const idx = synced.findIndex((c) => c.id === canvasId);
      if (idx === -1) return state;

      // Flush the live mirror into the active instance before mutating the array
      // (so removing a NON-active canvas doesn't clobber the active mirror).
      const withMirror = synced.map((c) =>
        c.id === activeCanvasId ? instanceFromMirror(state, c.id, c.ordinal) : c,
      );
      const remaining = withMirror.filter((c) => c.id !== canvasId);

      if (remaining.length === 0) {
        // Last canvas removed — empty mirror + close canvas.
        useCanvasStore.getState().editorRef.current = null;
        return {
          isCanvasOpen: false,
          isCanvasFullscreen: false,
          canvases: [],
          activeCanvasId: null,
          ...EMPTY_MIRROR,
        };
      }

      // Removing the active canvas → pick the adjacent one (clamp to bounds).
      let nextActiveId = activeCanvasId;
      if (activeCanvasId === canvasId) {
        const newActiveIdx = Math.min(idx, remaining.length - 1);
        nextActiveId = remaining[newActiveIdx].id;
      }

      return {
        isCanvasOpen: true,
        canvases: remaining,
        activeCanvasId: nextActiveId,
        ...mirrorOf(remaining, nextActiveId),
      };
    });
  },

  // Phase 9: Reset to initial state on sign-out
  reset: () => {
    // Clear HTML rAF throttle state (IMPL-034 + R1) — prevents a deferred
    // partial from writing a tab after a sign-out reset.
    if (htmlRafId) {
      cancelAnimationFrame(htmlRafId);
      htmlRafId = null;
    }
    pendingHtmlByTool.clear();
    // Reset the monotonic ordinal ceiling — a fresh store starts at Canvas 1.
    highestOrdinalSeen = 0;
    // Clear editor ref before reset
    useCanvasStore.getState().editorRef.current = null;
    set({ ...initialCanvasState, editorRef: { current: null } });
  },
}));

// ── Debounced Auto-Save ──────────────────────────────────────────
// Serializes at fire time (debounced — see the auto-save subscriber below);
// the timeout validates the scheduled conversationId against the live store
// (T1 fix) so a stale timeout cannot write the wrong session's data after a
// rapid session switch.

let saveTimeout: ReturnType<typeof setTimeout> | null = null;
let switchingSession = false; // Guard: suppress auto-save during switchCanvasSession

/** Cancel any queued debounced auto-save. Called by switchCanvasSession
 *  to prevent the T1 race condition (stale save after session switch). */
export function cancelPendingSave(): void {
  if (saveTimeout) {
    clearTimeout(saveTimeout);
    saveTimeout = null;
  }
}

// ── Session Swap Functions (exported, NOT store actions) ─────────
// These are standalone functions to avoid circular deps with canvas-persistence.

/**
 * Serialize current store state into a CanvasStateToPersist object.
 * Used by switchCanvasSession and debounced auto-save.
 */
export function serializeCanvasState(
  state: CanvasStore,
  conversationId: string,
): CanvasStateToPersist {
  // Track C1: persist the multi-canvas array (source of truth), with the active
  // canvas's mirror flushed back in so a raw setState that bypassed the
  // chokepoint is still captured. The legacy single-canvas columns are written
  // from the ACTIVE canvas mirror so a downgrade keeps restoring the active tabs.
  const { canvases, activeCanvasId } = ensureActiveCanvas(state);
  const synced = canvases.map((c) =>
    c.id === activeCanvasId ? instanceFromMirror(state, c.id, c.ordinal) : c,
  );
  return {
    conversationId,
    openTabs: JSON.stringify(state.openTabs),
    activeTabId: state.activeTabId ?? null,
    mode: state.mode ?? null,
    activeFilePath: state.activeFile?.filePath ?? null,
    widgetSpec: null,
    widgetTitle: null,
    isCanvasOpen: state.isCanvasOpen,
    canvases: JSON.stringify({ canvases: synced, activeCanvasId }),
  };
}

/**
 * Reconstruct the multi-canvas store fields from a persisted row (Track C1).
 *
 * Prefers the new `canvases` JSON (multi-canvas source of truth). For a legacy
 * pre-0053 row (canvases = NULL), synthesizes ONE Canvas 1 (ordinal 1) from the
 * legacy single-canvas columns so existing users keep ALL their artifacts on
 * upgrade. Returns the canvases array + active id + the projected mirror, ready
 * to spread into setState.
 */
function deserializeCanvasState(saved: CanvasStateToPersist): {
  canvases: CanvasInstance[];
  activeCanvasId: string | null;
} & CanvasMirrorFields {
  // Prefer the new multi-canvas column when present.
  if (saved.canvases) {
    try {
      const parsed = JSON.parse(saved.canvases) as {
        canvases?: CanvasInstance[];
        activeCanvasId?: string | null;
      };
      const canvases = Array.isArray(parsed.canvases) ? parsed.canvases : [];
      if (canvases.length > 0) {
        const activeCanvasId =
          parsed.activeCanvasId && canvases.some((c) => c.id === parsed.activeCanvasId)
            ? parsed.activeCanvasId
            : canvases[0].id;
        const normalized = canvases.map((item) => {
          const canvas = { ...item } as CanvasInstance & Record<string, unknown>;
          delete canvas.widgetSpec;
          delete canvas.widgetTitle;
          delete canvas.widgetSource;
          delete canvas.isSpecStreaming;
          return canvas as CanvasInstance;
        });
        // Keep createCanvas monotonic against the loaded session's ordinals.
        noteOrdinals(normalized);
        return {
          canvases: normalized,
          activeCanvasId,
          ...mirrorOf(normalized, activeCanvasId),
        };
      }
    } catch (e) {
      console.warn('[Canvas] Failed to parse canvases, falling back to legacy columns:', e);
    }
  }

  // Legacy single-canvas row (canvases NULL or unparseable) → synthesize Canvas 1.
  const openTabs: TabState[] = (() => {
    try {
      return JSON.parse(saved.openTabs || '[]');
    } catch (e) {
      console.warn('[Canvas] Failed to parse openTabs, resetting:', e);
      return [];
    }
  })();
  const mode = saved.mode && VALID_CANVAS_MODES.has(saved.mode) ? (saved.mode as CanvasMode) : null;
  const activeFile = saved.activeFilePath
    ? {
        filePath: saved.activeFilePath,
        fileName: extractFileName(saved.activeFilePath),
        extension: extractExtension(extractFileName(saved.activeFilePath)),
      }
    : null;
  // A truly-empty legacy row (no tabs, never opened) → no canvas.
  if (openTabs.length === 0 && mode === null) {
    return {
      canvases: [],
      activeCanvasId: null,
      ...EMPTY_MIRROR,
    };
  }

  const id = generateCanvasId();
  const canvas: CanvasInstance = {
    id,
    ordinal: 1,
    openTabs,
    activeTabId: saved.activeTabId,
    mode,
    activeFile,
    isDirty: false,
    lastSaved: null,
    editorContent: null,
    pendingSetContent: null,
    workbookData: null,
  };
  const canvases = [canvas];
  noteOrdinals(canvases);
  return {
    canvases,
    activeCanvasId: id,
    ...mirrorOf(canvases, id),
  };
}

/**
 * Switch canvas state to a different session.
 * Save current → Load new → Update store. DB is source of truth.
 */
export async function switchCanvasSession(newConversationId: string): Promise<void> {
  // Short-circuit: skip if we're already on this conversation (prevents redundant
  // DB round-trips when AppShell effect fires after gallery editArtifact)
  if (useCanvasStore.getState().conversationId === newConversationId) return;

  // T1 fix: Cancel any pending debounced save to prevent stale writes
  cancelPendingSave();

  // Suppress auto-save subscriber while we do the atomic save+load+setState
  switchingSession = true;
  try {
    const store = useCanvasStore.getState();
    const currentConvId = store.conversationId;

    // 1. Save current state if we have one. Never let a failed save break the
    // session switch — in particular, an ephemeral (never-promoted) launchpad
    // conversation has no `conversations` row, so the canvas_state FK insert
    // fails (code 787). Canvas state for a session that never persisted is
    // worthless; warn and move on.
    if (currentConvId) {
      try {
        await saveCanvasState(serializeCanvasState(store, currentConvId));
      } catch (err) {
        console.warn(
          '[Canvas] Skipping state save for outgoing session (likely ephemeral, no conversations row):',
          err,
        );
      }
    }

    // 2. Load new state. Reset the ordinal ceiling so each session numbers its
    // canvases independently; deserializeCanvasState re-establishes it from the
    // loaded canvases via noteOrdinals.
    highestOrdinalSeen = 0;
    const saved = await loadCanvasState(newConversationId);

    if (saved) {
      // Suppress canvas restore when on a full-page view (close-on-navigate guard).
      // Use the canonical FULL_PAGE_VIEWS — a previously-inlined copy here drifted
      // (missing `explore`/`studio`) and caused the "wrong canvas on Explore" bug.
      // The dynamic import avoids the layoutStore<->canvasStore static circular dep.
      const { useLayoutStore, FULL_PAGE_VIEWS } = await import('@/stores/layoutStore');
      const suppressCanvas = FULL_PAGE_VIEWS.has(useLayoutStore.getState().viewMode);

      // Restore saved state — prefers the new `canvases` column, falling back to
      // synthesizing Canvas 1 from the legacy single-canvas columns (existing-
      // session migration; no artifact loss on upgrade).
      const restored = deserializeCanvasState(saved);
      useCanvasStore.setState({
        conversationId: newConversationId,
        canvases: restored.canvases,
        activeCanvasId: restored.activeCanvasId,
        openTabs: restored.openTabs,
        activeTabId: restored.activeTabId,
        mode: restored.mode,
        activeFile: restored.activeFile,
        workbookData: restored.workbookData,
        editorContent: restored.editorContent,
        pendingSetContent: restored.pendingSetContent,
        isDirty: restored.isDirty,
        lastSaved: restored.lastSaved,
        isCanvasOpen: suppressCanvas ? false : saved.isCanvasOpen,
      });
    } else {
      // Fresh session — clear canvas (empty multi-canvas state + mirror)
      useCanvasStore.setState({
        conversationId: newConversationId,
        canvases: [],
        activeCanvasId: null,
        openTabs: [],
        activeTabId: null,
        mode: null,
        activeFile: null,
        workbookData: null,
        pendingSetContent: null,
        lastSaved: null,
        isCanvasOpen: false,
        isDirty: false,
        editorContent: null,
      });
    }
  } finally {
    switchingSession = false;
  }
}

// Auto-clear selection when mode or active file changes
useCanvasStore.subscribe((state, prevState) => {
  if (
    state.mode !== prevState.mode ||
    state.activeFile !== prevState.activeFile ||
    state.activeTabId !== prevState.activeTabId
  ) {
    const patch: Partial<CanvasStore> = {};
    if (state.selection !== null) {
      patch.selection = null;
      patch.selectionRect = null;
    }
    if (state.visualAnnotation.status !== 'idle') {
      patch.visualAnnotation = EMPTY_VISUAL_ANNOTATION_STATE;
    }
    if (state.pickModeActive) {
      patch.pickModeActive = false;
    }
    if (state.lastSelection !== null) {
      patch.lastSelection = null;
    }
    if (Object.keys(patch).length > 0) {
      useCanvasStore.setState(patch);
    }
  }
});

// ── Debounced auto-save subscriber ──────────────────────────────
// Watches for changes to persisted fields and auto-saves after 1s debounce.
// PERF FIX: serialization is deferred into the debounced timeout. It used to
// run eagerly on EVERY store write where a persisted field changed — during
// HTML streaming that's every rAF frame (~60/s) of full-state
// JSON.stringify. Now the per-frame cost is just the reference checks below;
// the snapshot is taken at most once per quiet second, at fire time.
// T1 safety (stale timeout writing the wrong session's data after a rapid
// session switch) is preserved two ways: switchCanvasSession still calls
// cancelPendingSave() + does its own atomic flush, and the timeout re-checks
// that the conversationId hasn't changed since it was scheduled.
useCanvasStore.subscribe((state, prevState) => {
  // Skip if no conversationId (canvas not bound to a session)
  if (!state.conversationId) return;

  // Skip if switchCanvasSession is doing an atomic save+load+setState
  if (switchingSession) return;

  // Check if any persisted field changed. Track C1: also watch `canvases` so a
  // multi-canvas change (create/switch/remove, or a per-canvas mutation that
  // only altered a non-active instance) triggers a save even when the active
  // mirror reference is unchanged.
  const changed =
    state.canvases !== prevState.canvases ||
    state.activeCanvasId !== prevState.activeCanvasId ||
    state.openTabs !== prevState.openTabs ||
    state.activeTabId !== prevState.activeTabId ||
    state.mode !== prevState.mode ||
    state.activeFile !== prevState.activeFile ||
    state.isCanvasOpen !== prevState.isCanvasOpen;

  if (changed) {
    // Capture the conversation the save was scheduled for; the timeout
    // re-validates it so a stale fire can never persist under the wrong id.
    const scheduledConvId = state.conversationId;
    cancelPendingSave();
    saveTimeout = setTimeout(() => {
      saveTimeout = null;
      if (switchingSession) return;
      const current = useCanvasStore.getState();
      if (current.conversationId !== scheduledConvId) return;
      saveCanvasState(serializeCanvasState(current, scheduledConvId)).catch((err: unknown) => {
        console.warn('[Canvas] Auto-save failed:', err);
      });
    }, 1000); // 1s debounce
  }
});

// ── Dev-only mirror invariant assertion (Track C1 premortem) ────────
// In development, after every store change, assert the top-level mirror fields
// EQUAL mirrorOf(canvases, activeCanvasId). A divergence means some write
// bypassed the updateActiveCanvas chokepoint — surfaced loudly so it is caught
// in dev, never silently shipped. Stripped from production builds.
if (process.env.NODE_ENV === 'development') {
  useCanvasStore.subscribe((state) => {
    // Only meaningful once a canvas exists; a lazy-bootstrap mirror (canvases
    // empty but mirror populated by a raw setState) is reconciled by the next
    // chokepoint call, so skip the empty-canvases case.
    if (state.canvases.length === 0) return;
    const expected = mirrorOf(state.canvases, state.activeCanvasId);
    const keys = Object.keys(expected) as (keyof CanvasMirrorFields)[];
    for (const k of keys) {
      if (state[k] !== expected[k]) {
        console.error(
          `[canvasStore] mirror invariant violated: top-level "${String(k)}" ` +
            `diverged from active canvas. A write likely bypassed updateActiveCanvas.`,
          { topLevel: state[k], expected: expected[k] },
        );
        break;
      }
    }
  });
}

// Expose store to window for E2E testing
if (typeof window !== 'undefined' && process.env.NODE_ENV === 'development') {
  window.__CANVAS_STORE__ = useCanvasStore;
}
