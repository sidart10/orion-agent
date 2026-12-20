/**
 * HTML Stream Actions
 * IMPL-033: incremental canvas HTML streaming.
 *
 * SOURCE: the orion://tool/input-delta IPC event (IMPL-031) -> TOOL_INPUT_DELTA
 * machine event, which carries a canvas tool call's arguments as a sequence of
 * `partialJson` fragments that concatenate into the final tool-input JSON.
 * No sidecar module emits `toolInputDelta` today: the event came from the
 * removed Claude Agent SDK runtime (ADR-008), and the Pi event translator
 * (`src-tauri/sidecar/engine/pi-events.mjs`) skips `toolcall_delta`.
 *
 * These actions accumulate partial tool input for the Canvas `html` action and
 * commit progressive content through the shared Canvas store.
 *
 * The rAF throttle lives in the store (`canvasStore.ts::updateStreamingHtml`),
 * not in this parser action.
 *
 * Per-toolId state (buffer + begun) is module-scoped rather than in machine
 * context because it is a pure parse buffer that never needs to survive across
 * streams. initHtmlStream
 * (STREAM_START) and resetHtmlStream (RESET/COMPLETE/streaming-exit) clear it.
 */

import type { StreamingContext } from '../context'
import type { StreamingEvent } from '../events'
import { extractStreamingHtmlInput } from '@/lib/canvas/partial-tool-input'
import { useCanvasStore } from '@/stores/canvasStore'

/**
 * Per-toolId accumulation buffer. Each TOOL_INPUT_DELTA appends its
 * `partialJson` fragment here, keyed by toolId, so multiple in-flight canvas
 * tool calls never cross-contaminate.
 */
const htmlBuffers = new Map<string, string>()

/**
 * Set of toolIds for which beginHtmlStream has already been called. The first
 * time a tool's buffer yields an html action with a non-null html value we open
 * the streaming tab exactly once; every subsequent delta only updates it.
 */
const begunTools = new Set<string>()

/**
 * Per-toolId cache of the resolved `action` discriminator (R4, CODE_REVIEW).
 * Once a tool's `action` has fully arrived it is stable for the rest of the
 * stream, so we cache it and never re-decide the gate. We intentionally do NOT
 * cache `title`: in the `action,title,html` field order `action` resolves
 * BEFORE `title`, so caching title at action-resolve time would freeze a stale
 * `undefined`. `title` is read fresh from the extractor at begin time (which
 * fires once, on the first html-bearing delta — title is present by then).
 * Cleared alongside the buffers by clearHtmlStreamState.
 */
const resolvedActionByTool = new Map<string, string>()

/**
 * Clear all per-toolId streaming buffers + begun markers + resolved-meta cache.
 * Shared by initHtmlStream (STREAM_START) and resetHtmlStream
 * (RESET / COMPLETE / streaming-state exit).
 */
function clearHtmlStreamState(): void {
  htmlBuffers.clear()
  begunTools.clear()
  resolvedActionByTool.clear()
}

/**
 * Initialize HTML streaming buffers on stream start.
 * Side-effect action (not assign) — mirrors resetInlineWidgetStream so it runs
 * outside assign (assign factories can be called twice in React StrictMode).
 */
export const initHtmlStream = (): void => {
  clearHtmlStreamState()
}

/**
 * Reset HTML streaming buffers.
 * Runs on RESET, COMPLETE, and as a streaming-state exit action so a finished or
 * abandoned stream never bleeds partial state into the next one.
 */
export const resetHtmlStream = (): void => {
  clearHtmlStreamState()
}

/**
 * Abort any in-flight HTML stream on a machine abort path (R2, CODE_REVIEW).
 *
 * Runs ONLY on the explicit CANCEL / ERROR transitions (never on the streaming
 * `exit` array or the happy COMPLETE path — those would race the interceptor's
 * authoritative finalize and wipe the tab before the full html lands). Clears
 * the store's stuck `htmlStreaming` flags for EVERY streaming tab (no toolId —
 * the machine abort is wholesale) AND drops the module-scoped parse buffers, so
 * a cancelled/errored canvas-html tool never leaves its tab wedged at
 * `htmlStreaming:true` forever (perpetual gold chip, bridgeless render).
 */
export const abortHtmlStream = (): void => {
  useCanvasStore.getState().abortStreamingHtml()
  clearHtmlStreamState()
}

/**
 * Accumulate a partial canvas tool-input JSON fragment, extract the current
 * html-action fields, and drive the canvas store.
 *
 * Side-effect action (not assign): appends to the module-scoped buffer, runs the
 * (never-throwing) IMPL-032 extractor, and:
 *   - the FIRST time `action==='html' && html!=null` for a toolId, calls
 *     useCanvasStore.getState().beginHtmlStream(toolId, title) and marks it begun;
 *   - on EVERY such delta, calls
 *     useCanvasStore.getState().updateStreamingHtml(toolId, html) (rAF-throttled
 *     per-toolId inside the store, IMPL-034 + R1).
 *
 * A non-HTML canvas action (for example action==='open_file') MUST NEVER begin a
 * stream — the action gate below guarantees that.
 *
 * R4 (CODE_REVIEW): once a tool's `action`/`title` discriminator has resolved it
 * is cached and reused, so each subsequent delta reuses it instead of re-deciding
 * the gate. The `html` body is still decoded full-buffer per delta — see TODO.
 */
export const processHtmlStream = ({ event }: { context: StreamingContext; event: StreamingEvent }): void => {
  if (event.type !== 'TOOL_INPUT_DELTA') return

  const { toolId, partialJson } = event
  if (!toolId) return

  // Accumulate this fragment onto the per-tool buffer.
  const accumulated = (htmlBuffers.get(toolId) ?? '') + (partialJson ?? '')
  htmlBuffers.set(toolId, accumulated)

  // TODO(perf): html re-decoded full-buffer per delta; incremental decode deferred.
  const { action, title, html } = extractStreamingHtmlInput(accumulated)

  // R4: cache the resolved `action` discriminator once known and reuse it so we
  // never re-decide the gate. `title` is read fresh (see resolvedActionByTool).
  let resolvedAction = resolvedActionByTool.get(toolId)
  if (resolvedAction == null) {
    if (action == null) return // wait for the discriminator rather than guess.
    resolvedAction = action
    resolvedActionByTool.set(toolId, resolvedAction)
  }

  // Gate: only the html canvas action drives the HTML preview. A non-html
  // action (open_file, close, etc.) never begins or updates an HTML stream.
  if (resolvedAction !== 'html') return
  if (html == null) return

  const store = useCanvasStore.getState()

  // Begin the streaming tab exactly once per toolId (title read fresh here).
  if (!begunTools.has(toolId)) {
    store.beginHtmlStream(toolId, title)
    begunTools.add(toolId)
  }

  // Always push the latest (monotonically growing) html — throttled per-toolId
  // in the store so concurrent tools never cross-contaminate (R1).
  store.updateStreamingHtml(toolId, html)
}
