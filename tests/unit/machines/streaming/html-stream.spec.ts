/**
 * HTML Stream Action Tests (IMPL-033)
 *
 * Covers the streaming-machine action that turns Claude `input_json_delta`
 * fragments (forwarded as TOOL_INPUT_DELTA machine events) into incremental
 * canvas HTML preview updates via the IMPL-034 store actions.
 *
 * Convergence criteria covered:
 *  1. single full-JSON delta begins + updates once
 *  2. multi-delta accumulates then updates
 *  3. non-HTML Canvas action (open_file) never begins
 *  4. reset clears buffers
 *  5. stale-requestId delta ignored (guarded upstream in tauri-event-handlers —
 *     verified here by the action's own event-type guard for the non-delta case)
 *  + begin fires exactly once across many deltas; per-toolId isolation.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

// ---- Mock the canvas store BEFORE importing the module under test ----
const mockCanvasStore = {
  beginHtmlStream: vi.fn(),
  updateStreamingHtml: vi.fn(),
  abortStreamingHtml: vi.fn(),
}

vi.mock('@/stores/canvasStore', () => ({
  useCanvasStore: Object.assign(
    (selector: (s: typeof mockCanvasStore) => unknown) => selector(mockCanvasStore),
    {
      getState: () => mockCanvasStore,
    },
  ),
}))

import {
  processHtmlStream,
  initHtmlStream,
  resetHtmlStream,
  abortHtmlStream,
} from '@/machines/streaming/actions/html-stream'
import type { StreamingContext } from '@/machines/streaming/context'
import type { StreamingEvent } from '@/machines/streaming/events'

// Minimal context stand-in — processHtmlStream only reads `event`.
const ctx = {} as StreamingContext

/** Build a TOOL_INPUT_DELTA event. */
function delta(toolId: string, partialJson: string): StreamingEvent {
  return { type: 'TOOL_INPUT_DELTA', toolId, partialJson } as StreamingEvent
}

beforeEach(() => {
  mockCanvasStore.beginHtmlStream.mockClear()
  mockCanvasStore.updateStreamingHtml.mockClear()
  mockCanvasStore.abortStreamingHtml.mockClear()
  // Clear module-scoped per-toolId buffers between tests.
  resetHtmlStream()
})

describe('processHtmlStream — single full-JSON delta', () => {
  it('begins the stream once and updates once when the whole JSON arrives in one delta', () => {
    const json = JSON.stringify({ action: 'html', title: 'My Page', html: '<h1>Hi</h1>' })
    processHtmlStream({ context: ctx, event: delta('tool-1', json) })

    expect(mockCanvasStore.beginHtmlStream).toHaveBeenCalledTimes(1)
    expect(mockCanvasStore.beginHtmlStream).toHaveBeenCalledWith('tool-1', 'My Page')
    expect(mockCanvasStore.updateStreamingHtml).toHaveBeenCalledTimes(1)
    // R1: updateStreamingHtml now takes (toolId, html) for per-toolId routing.
    expect(mockCanvasStore.updateStreamingHtml).toHaveBeenCalledWith('tool-1', '<h1>Hi</h1>')
  })
})

describe('processHtmlStream — multi-delta accumulation', () => {
  it('accumulates fragments across deltas, begins once, and updates as html grows', () => {
    const toolId = 'tool-multi'
    // Stream the same final JSON split across several truncated fragments.
    // Pre-html prefix: action + title arrive before any html bytes.
    processHtmlStream({ context: ctx, event: delta(toolId, '{"action":"html",') })
    // No html yet -> no begin, no update.
    expect(mockCanvasStore.beginHtmlStream).not.toHaveBeenCalled()
    expect(mockCanvasStore.updateStreamingHtml).not.toHaveBeenCalled()

    processHtmlStream({ context: ctx, event: delta(toolId, '"title":"T",') })
    expect(mockCanvasStore.beginHtmlStream).not.toHaveBeenCalled()

    // First html bytes -> begin once + update.
    processHtmlStream({ context: ctx, event: delta(toolId, '"html":"<!DOCTYPE html>') })
    expect(mockCanvasStore.beginHtmlStream).toHaveBeenCalledTimes(1)
    expect(mockCanvasStore.beginHtmlStream).toHaveBeenCalledWith(toolId, 'T')
    expect(mockCanvasStore.updateStreamingHtml).toHaveBeenLastCalledWith(toolId, '<!DOCTYPE html>')

    // More html -> still begun once, update grows monotonically.
    processHtmlStream({ context: ctx, event: delta(toolId, '<body>hi</body>') })
    expect(mockCanvasStore.beginHtmlStream).toHaveBeenCalledTimes(1)
    expect(mockCanvasStore.updateStreamingHtml).toHaveBeenLastCalledWith(toolId, '<!DOCTYPE html><body>hi</body>')

    // Closing of the value + object.
    processHtmlStream({ context: ctx, event: delta(toolId, '"}') })
    expect(mockCanvasStore.beginHtmlStream).toHaveBeenCalledTimes(1)
    expect(mockCanvasStore.updateStreamingHtml).toHaveBeenLastCalledWith(toolId, '<!DOCTYPE html><body>hi</body>')
    // Updates ran once per html-bearing delta (3 of the 5 deltas carried html).
    expect(mockCanvasStore.updateStreamingHtml).toHaveBeenCalledTimes(3)
  })
})

describe('processHtmlStream — non-html canvas action never begins', () => {
  it('does not begin or update for an open_file action', () => {
    const json = JSON.stringify({ action: 'open_file', filePath: '/tmp/report.html' })
    processHtmlStream({ context: ctx, event: delta('tool-file', json) })

    expect(mockCanvasStore.beginHtmlStream).not.toHaveBeenCalled()
    expect(mockCanvasStore.updateStreamingHtml).not.toHaveBeenCalled()
  })

  it('does not begin while the action discriminator has not fully arrived', () => {
    // `"action":"ht` is truncated mid-value -> action !== 'html' yet.
    processHtmlStream({ context: ctx, event: delta('tool-partial', '{"action":"ht') })
    expect(mockCanvasStore.beginHtmlStream).not.toHaveBeenCalled()
    expect(mockCanvasStore.updateStreamingHtml).not.toHaveBeenCalled()
  })
})

describe('processHtmlStream — reset clears buffers', () => {
  it('resetHtmlStream drops accumulated state so a later delta restarts cleanly', () => {
    const toolId = 'tool-reset'
    // Partial accumulation that has not yet reached html.
    processHtmlStream({ context: ctx, event: delta(toolId, '{"action":"html","title":"A",') })
    expect(mockCanvasStore.beginHtmlStream).not.toHaveBeenCalled()

    // Reset wipes the buffer.
    resetHtmlStream()

    // A fresh full delta for the same toolId begins exactly once (the begun marker
    // was cleared too) — proving the buffer did not retain the earlier prefix.
    const json = JSON.stringify({ action: 'html', title: 'B', html: '<p>new</p>' })
    processHtmlStream({ context: ctx, event: delta(toolId, json) })
    expect(mockCanvasStore.beginHtmlStream).toHaveBeenCalledTimes(1)
    expect(mockCanvasStore.beginHtmlStream).toHaveBeenCalledWith(toolId, 'B')
    expect(mockCanvasStore.updateStreamingHtml).toHaveBeenCalledWith(toolId, '<p>new</p>')
  })

  it('initHtmlStream also clears buffers (STREAM_START)', () => {
    const toolId = 'tool-init'
    processHtmlStream({ context: ctx, event: delta(toolId, '{"action":"html","html":"<a>') })
    expect(mockCanvasStore.beginHtmlStream).toHaveBeenCalledTimes(1)

    initHtmlStream()
    mockCanvasStore.beginHtmlStream.mockClear()

    // After init, the begun marker is gone -> next html delta begins again.
    processHtmlStream({ context: ctx, event: delta(toolId, '{"action":"html","html":"<b>') })
    expect(mockCanvasStore.beginHtmlStream).toHaveBeenCalledTimes(1)
  })
})

describe('processHtmlStream — guards & isolation', () => {
  it('ignores a non-TOOL_INPUT_DELTA event (e.g. a stale-handled / wrong event)', () => {
    const wrong = { type: 'TOOL_PROGRESS', toolId: 'x', toolName: 'y', elapsedSeconds: 1 } as StreamingEvent
    processHtmlStream({ context: ctx, event: wrong })
    expect(mockCanvasStore.beginHtmlStream).not.toHaveBeenCalled()
    expect(mockCanvasStore.updateStreamingHtml).not.toHaveBeenCalled()
  })

  it('begins exactly once across many html-bearing deltas for one toolId', () => {
    const toolId = 'tool-once'
    processHtmlStream({ context: ctx, event: delta(toolId, '{"action":"html","html":"<1>') })
    processHtmlStream({ context: ctx, event: delta(toolId, '<2>') })
    processHtmlStream({ context: ctx, event: delta(toolId, '<3>') })
    expect(mockCanvasStore.beginHtmlStream).toHaveBeenCalledTimes(1)
    expect(mockCanvasStore.updateStreamingHtml).toHaveBeenCalledTimes(3)
  })

  it('keeps separate buffers per toolId (no cross-contamination)', () => {
    processHtmlStream({ context: ctx, event: delta('tool-a', '{"action":"html","html":"<aaa>') })
    processHtmlStream({ context: ctx, event: delta('tool-b', '{"action":"html","html":"<bbb>') })

    expect(mockCanvasStore.beginHtmlStream).toHaveBeenCalledTimes(2)
    // R1: per-toolId routing — each call carries its own toolId.
    expect(mockCanvasStore.updateStreamingHtml).toHaveBeenNthCalledWith(1, 'tool-a', '<aaa>')
    expect(mockCanvasStore.updateStreamingHtml).toHaveBeenNthCalledWith(2, 'tool-b', '<bbb>')

    // Growing tool-a does not pick up tool-b bytes.
    processHtmlStream({ context: ctx, event: delta('tool-a', '<aaa2>') })
    expect(mockCanvasStore.updateStreamingHtml).toHaveBeenLastCalledWith('tool-a', '<aaa><aaa2>')
  })
})

// ── R2 (CODE_REVIEW): abortHtmlStream clears store + module buffers ──────────
describe('abortHtmlStream (R2 — machine CANCEL/ERROR abort path)', () => {
  it('clears the store streaming flags (argument-less, wholesale) and the parse buffers', () => {
    // Begin a stream so a buffer + begun marker exist.
    processHtmlStream({
      context: ctx,
      event: delta('tool-x', '{"action":"html","title":"X","html":"<p>partial</p>'),
    })
    expect(mockCanvasStore.beginHtmlStream).toHaveBeenCalledTimes(1)

    // Abort: clears the store (no toolId — every streaming tab) AND the buffers.
    abortHtmlStream()
    expect(mockCanvasStore.abortStreamingHtml).toHaveBeenCalledTimes(1)
    // Wholesale abort — called with no toolId so the store clears ALL streaming tabs.
    expect(mockCanvasStore.abortStreamingHtml).toHaveBeenCalledWith()

    // Buffers were cleared: a fresh full delta for the same toolId begins anew.
    mockCanvasStore.beginHtmlStream.mockClear()
    const json = JSON.stringify({ action: 'html', title: 'Y', html: '<p>fresh</p>' })
    processHtmlStream({ context: ctx, event: delta('tool-x', json) })
    expect(mockCanvasStore.beginHtmlStream).toHaveBeenCalledTimes(1)
    expect(mockCanvasStore.beginHtmlStream).toHaveBeenCalledWith('tool-x', 'Y')
  })
})
