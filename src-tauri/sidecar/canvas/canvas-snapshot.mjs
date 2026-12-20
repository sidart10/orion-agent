/**
 * canvas-snapshot.mjs — the `canvas_snapshot` MCP tool handler (IMPL-002c).
 *
 * AMENDMENT 2026-05-04 S4: replaces the useless `get_state` prose stub deleted in
 * IMPL-002 (which returned "Canvas state is managed on the frontend." — a no-op).
 * This tool returns STRUCTURED, queryable canvas metadata the agent can reason
 * about: every open tab (mode, file, content presence), the active tab, the canvas
 * dimensions, and the scroll position. It is the structural/cheap half of the
 * agent PERCEPTION loop — the diagnostic — while `canvas_screenshot` (IMPL-002b)
 * is the visual/expensive half — the proof. ("snapshot is the diagnostic;
 * screenshot is the proof.")
 *
 * Returns STRUCTURED STATE, never prose. The result shape the agent receives is:
 *   {
 *     tabs: [{ id, mode, filePath, contentType, htmlContentLength }],
 *     activeTabId,
 *     visualAnnotation, // status + surface/viewport/mark/screenshot metadata, no dataUrl bytes
 *     dimensions,        // { width, height } | null
 *     scrollPosition     // { x, y } | null
 *   }
 *
 * ── Architecture (matches the rest of canvas-tools.mjs) ──────────────────────
 * Canvas sidecar tools do NOT call Tauri `invoke()` or read the renderer Zustand
 * store directly — the sidecar runs in a separate Node process with no handle to
 * the renderer's in-memory state. Instead, every `mcp__canvas__*` tool returns an
 * ACTION DESCRIPTOR, and the frontend `useCanvasToolInterceptor` hook reacts to
 * the matching tool completion in the activity stream. For this tool the frontend
 * interceptor:
 *   1. reads the live canvas state from the Zustand `canvasStore` via the single
 *      canonical `getCanvasSnapshot()` selector (added in canvasStore.ts), which
 *      maps each open TabState + the active tab + canvas dimensions/scroll into
 *      the snapshot shape above (`htmlContentLength` is derived from each tab's
 *      `htmlContent` string length),
 *   2. resolves that structured snapshot back to the agent as the tool's result.
 *
 * This mirrors how `sheet_operation` and `canvas_screenshot` return action
 * descriptors for the interceptor to act on (we reuse the established
 * frontend-interceptor descriptor pattern rather than inventing a new IPC
 * mechanism). The selector name (`getCanvasSnapshot`) is the single canonical
 * source so the bridge has exactly one place to read from.
 */

/** The canvasStore selector the frontend interceptor reads the live snapshot from. */
export const SNAPSHOT_SELECTOR = 'getCanvasSnapshot';

/**
 * The `mcp__canvas__canvas_snapshot` tool result shape.
 *
 * It is an action descriptor (NOT the resolved state). The frontend interceptor
 * recognizes `action: 'snapshot'`, reads the live canvas state via the
 * `getCanvasSnapshot()` selector named here, and surfaces the structured snapshot
 * back to the agent as the tool's resolved result.
 *
 * @returns {{ success: true, action: 'snapshot', selector: string }}
 */
export function buildSnapshotAction() {
  return {
    success: true,
    action: 'snapshot',
    selector: SNAPSHOT_SELECTOR,
  };
}

/**
 * Tool handler for `canvas_snapshot`.
 *
 * Takes no input (the canvas to inspect is whatever is currently live). Returns
 * the action descriptor the frontend bridge acts on — the bridge reads the real
 * Zustand canvas state via `getCanvasSnapshot()` and resolves the structured
 * snapshot. This handler NEVER returns the old "managed on the frontend" prose
 * stub; the real, queryable data comes from the live store via the selector.
 *
 * @param {object} [_input] - Unused; the tool inspects the current live canvas.
 * @param {object} [deps]
 * @param {(msg: string) => void} [deps.log] - Optional logger.
 * @returns {Promise<{ success: true, action: 'snapshot', selector: string }>}
 */
export async function handleCanvasSnapshot(_input, deps = {}) {
  const { log } = deps;
  if (typeof log === 'function') {
    log('Canvas: canvas_snapshot requested → read live canvas state via getCanvasSnapshot()');
  }
  return buildSnapshotAction();
}
