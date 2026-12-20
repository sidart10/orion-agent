/**
 * canvas-screenshot.mjs — the `canvas_screenshot` MCP tool handler (IMPL-002b).
 *
 * AMENDMENT 2026-05-04 S3: closes the agent's PERCEPTION loop. After the agent
 * renders to the Canvas with the `html` action it has no way
 * to SEE what it produced, so it cannot critique or iterate. This tool captures
 * the live canvas and returns `{ path, width, height, sizeBytes }` pointing at a
 * real PNG on disk — the agent then `Read`s that path to visually verify and fix
 * what it rendered. ("snapshot is the diagnostic; screenshot is the proof.")
 *
 * Returns the PATH ONLY — never the raw PNG bytes/base64. Inlining the bytes into
 * the activity stream would blow up token cost (per the task's stated invariant).
 *
 * ── Architecture (matches the rest of canvas-tools.mjs) ──────────────────────
 * Canvas sidecar tools do NOT call Tauri `invoke()` directly — the sidecar runs
 * in a separate Node process with no IPC handle to the Rust command bus. Instead,
 * every `mcp__canvas__*` tool returns an ACTION DESCRIPTOR, and the frontend
 * `useCanvasToolInterceptor` hook reacts to the matching tool completion in the
 * activity stream. For this tool the frontend interceptor:
 *   1. captures the live canvas DOM with `html-to-image`'s `toPng` (the SAME
 *      primitive `useWidgetExports.handleDownloadPng` already uses), producing a
 *      `data:image/png;base64,...` URL + the rendered width/height,
 *   2. invokes the NEW `canvas_capture_screenshot` Tauri command with that data
 *      URL + dimensions,
 *   3. the Rust command decodes the base64, writes the PNG to the OS temp dir as
 *      `orion-screenshot-{pid}-{ts}.png` (the existing canvas.rs convention), and
 *      returns `{ path, width, height, sizeBytes }`.
 *
 * The Rust command name (`canvas_capture_screenshot`) is named here so the
 * frontend bridge knows which command to invoke; the sidecar itself never calls
 * it. This mirrors how `sheet_operation` returns `{ action: 'sheet_get_data', … }`
 * for the interceptor to act on, rather than performing the read in-process.
 */

/** The Tauri command the frontend interceptor invokes to persist the capture. */
export const CAPTURE_COMMAND = 'canvas_capture_screenshot';

/**
 * The `mcp__canvas__canvas_screenshot` tool result shape.
 *
 * It is an action descriptor (NOT the captured bytes). The frontend interceptor
 * recognizes `action: 'capture_screenshot'`, performs the DOM capture, invokes
 * the `command` named here, and surfaces `{ path, width, height, sizeBytes }`
 * back to the agent as the tool's resolved result.
 *
 * @returns {{ success: true, action: 'capture_screenshot', command: string }}
 */
export function buildScreenshotAction() {
  return {
    success: true,
    action: 'capture_screenshot',
    command: CAPTURE_COMMAND,
  };
}

/**
 * Tool handler for `canvas_screenshot`.
 *
 * Takes no input (the canvas to capture is whatever is currently live). Returns
 * the action descriptor the frontend bridge acts on. Path-only by contract —
 * this handler never embeds PNG bytes.
 *
 * @param {object} [_input] - Unused; the tool captures the current live canvas.
 * @param {object} [deps]
 * @param {(msg: string) => void} [deps.log] - Optional logger.
 * @returns {Promise<{ success: true, action: 'capture_screenshot', command: string }>}
 */
export async function handleCanvasScreenshot(_input, deps = {}) {
  const { log } = deps;
  if (typeof log === 'function') {
    log('Canvas: canvas_screenshot requested → capture live canvas to tmpdir PNG');
  }
  return buildScreenshotAction();
}
