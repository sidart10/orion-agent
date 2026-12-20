/**
 * IMPL-037 — WAVE-4 CAPSTONE integration test: the full P5 progressive
 * HTML-streaming pipeline, end-to-end, over the REAL machine + store + the
 * REAL HtmlPreview component.
 *
 * This is the regression that protects every Wave-1..3 artifact of
 * WFS-canvas-html-streaming-2026-05-30:
 *
 *   IMPL-031  orion://tool/input-delta IPC  -> TOOL_INPUT_DELTA machine event
 *   IMPL-032  extractStreamingHtmlInput      (partial-JSON, never-throwing decoder)
 *   IMPL-033  html-stream.ts machine actions (accumulate -> extract -> store)
 *   IMPL-034  canvasStore beginHtmlStream / rAF-throttled updateStreamingHtml /
 *             finalizeStreamingHtmlForTool
 *   IMPL-035  useCanvasToolInterceptor complete-path finalize (no duplicate tab)
 *   IMPL-036  HtmlPreview progressive reader + gold "Streaming…" chip
 *
 * ── WHAT THIS DRIVES (minimal mocking — an INTEGRATION test) ──────────────────
 *   - the REAL streamingMachine actor (createActor), receiving a synthetic
 *     `input_json_delta` sequence reconstructed from a canvas action='html'
 *     tool-input JSON split into N fragments, sent as TOOL_INPUT_DELTA events
 *     after STREAM_START. processHtmlStream drives the REAL useCanvasStore.
 *   - the REAL useCanvasStore (beginHtmlStream + the rAF-throttled
 *     updateStreamingHtml + finalizeStreamingHtmlForTool).
 *   - the REAL HtmlPreview, mounted over the live store, asserting the gold
 *     "Streaming…" chip during streaming and the clean finalize after.
 *   - the REAL useCanvasToolInterceptor, driven over an activity stream whose
 *     completed canvas-html ToolItem carries the AUTHORITATIVE full rawInput.html
 *     — finalizing the SAME tab the stream opened (NO duplicate tab).
 *
 * Only the Tauri/IPC boundary is mocked (globally, via tests/setup.tsx +
 * focused module mocks below). The streaming SOURCE is synthesized here exactly
 * as the Claude engine forwards it: byte fragments of the tool-input JSON.
 *
 * ── rAF DETERMINISM ──────────────────────────────────────────────────────────
 * updateStreamingHtml is rAF-throttled in the store (IMPL-034), so partials are
 * coalesced into one set() per animation frame. We install a deterministic
 * requestAnimationFrame queue and flush frames EXPLICITLY (flushRaf()) so the
 * test is never wall-clock-flaky — assertions only ever fire on a flushed frame.
 *
 * @see tests/integration/canvas/full-roundtrip.spec.ts — IMPL-030 capstone idiom
 * @see src/machines/streaming/actions/html-stream.ts — the machine action under test
 * @see src/stores/canvasStore.ts — beginHtmlStream / updateStreamingHtml / finalize
 * @see src/components/canvas/editors/HtmlPreview.tsx — the streaming reader + chip
 * @see src/hooks/useCanvasToolInterceptor.ts — the complete-path finalize
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, waitFor, renderHook, act } from '@testing-library/react';
import '@testing-library/jest-dom';
import { createActor } from 'xstate';
import { createElement } from 'react';

import { streamingMachine } from '@/machines/streamingMachine';
import {
  useCanvasStore,
  BUFFER_PREFIX,
  isBufferPath,
} from '@/stores/canvasStore';
import { useCanvasToolInterceptor } from '@/hooks/useCanvasToolInterceptor';
import HtmlPreview from '@/components/canvas/editors/HtmlPreview';
import type { ActivityItem, ToolItem } from '@/components/chat/activity-types';

// ---------------------------------------------------------------------------
// Focused module mocks (in addition to the global Tauri mocks in setup.tsx).
// The interceptor imports @/lib/canvas (extension helpers) + artifact
// persistence; neither boundary is under test here, so stub them to no-ops.
// ---------------------------------------------------------------------------

vi.mock('@/lib/canvas', () => ({
  getExtension: (name: string) => {
    const parts = name.split('.');
    return parts.length > 1 ? parts[parts.length - 1].toLowerCase() : '';
  },
  getCanvasMode: (ext: string) => {
    const modes: Record<string, string> = {
      md: 'document', txt: 'plaintext', html: 'document',
      ts: 'code', tsx: 'code', py: 'code',
    };
    return modes[ext] ?? null;
  },
  isCanvasEditable: (ext: string) =>
    ['md', 'txt', 'html', 'ts', 'tsx', 'py'].includes(ext),
}));

vi.mock('@/lib/canvas/artifact-persistence', () => ({
  saveArtifact: vi.fn().mockResolvedValue('art_saved'),
  getArtifact: vi.fn().mockResolvedValue(null),
  searchArtifacts: vi.fn().mockResolvedValue([]),
}));

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('@/lib/path-service', () => ({
  isPathServiceReady: vi.fn(() => true),
  getOrionRoot: () => '/Users/test/Orion/vaults/uid-capstone',
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}));

// ---------------------------------------------------------------------------
// Deterministic requestAnimationFrame queue.
//
// The store's updateStreamingHtml coalesces partials into one set() per frame.
// Instead of relying on the browser/jsdom rAF (wall-clock, non-deterministic),
// we queue callbacks and flush them on demand so every assertion fires on a
// known frame boundary. cancelAnimationFrame removes a queued callback so the
// finalize path's "cancel pending rAF" branch behaves like production.
// ---------------------------------------------------------------------------

let rafQueue: Map<number, FrameRequestCallback>;
let rafSeq: number;
let originalRaf: typeof globalThis.requestAnimationFrame;
let originalCancelRaf: typeof globalThis.cancelAnimationFrame;

function installRafQueue(): void {
  rafQueue = new Map();
  rafSeq = 0;
  originalRaf = globalThis.requestAnimationFrame;
  originalCancelRaf = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback): number => {
    const id = ++rafSeq;
    rafQueue.set(id, cb);
    return id;
  }) as typeof globalThis.requestAnimationFrame;
  globalThis.cancelAnimationFrame = ((id: number): void => {
    rafQueue.delete(id);
  }) as typeof globalThis.cancelAnimationFrame;
}

function restoreRafQueue(): void {
  globalThis.requestAnimationFrame = originalRaf;
  globalThis.cancelAnimationFrame = originalCancelRaf;
}

/** Run every currently-queued frame callback (within a React act() commit). */
function flushRaf(): void {
  act(() => {
    const callbacks = [...rafQueue.values()];
    rafQueue.clear();
    for (const cb of callbacks) cb(performance.now());
  });
}

// ---------------------------------------------------------------------------
// Synthetic input_json_delta fragment generator.
//
// The Claude engine forwards a canvas tool call's arguments as a sequence of
// Anthropic input_json_delta fragments whose partial_json strings concatenate
// into the final tool-input JSON. We take a canvas action='html' tool-input
// object, JSON.stringify it, and slice it into N roughly-equal byte fragments —
// EXACTLY the on-the-wire shape the sidecar relays (IMPL-031).
// ---------------------------------------------------------------------------

function buildHtmlToolInputJson(title: string, html: string): string {
  // Flat object — action FIRST so the extractor sees `action:'html'` early,
  // then title, then the long html body (mirrors the canvas-tools.mjs schema).
  return JSON.stringify({ action: 'html', title, html });
}

/** Split a JSON string into n contiguous fragments (every byte preserved). */
function fragmentJson(json: string, n: number): string[] {
  const size = Math.ceil(json.length / n);
  const out: string[] = [];
  for (let i = 0; i < json.length; i += size) out.push(json.slice(i, i + size));
  return out;
}

// A ~1500-char HTML artifact body (the DoD fixture size).
function makeLargeHtmlBody(): string {
  const rows = Array.from(
    { length: 40 },
    (_, i) =>
      `    <li class="row" data-idx="${i}">Item ${i} — "quoted" & <escaped> content with a tab\there</li>`,
  ).join('\n');
  const body = [
    '<!DOCTYPE html>',
    '<html lang="en">',
    '<head><meta charset="utf-8"><title>Streaming Demo</title></head>',
    '<body>',
    '  <h1 class="title">Progressive HTML Demo</h1>',
    '  <p>This body streams in across many input_json_delta fragments.</p>',
    '  <ul class="list">',
    rows,
    '  </ul>',
    '  <footer>Generated incrementally.</footer>',
    '</body>',
    '</html>',
  ].join('\n');
  return body;
}

// ---------------------------------------------------------------------------
// Store reset (mirrors the IMPL-030 capstone + html-preview.spec.tsx idiom).
// ---------------------------------------------------------------------------

function resetCanvasStore(): void {
  useCanvasStore.setState({
    isCanvasOpen: false,
    mode: null,
    activeFile: null,
    isDirty: false,
    lastSaved: null,
    editorContent: null,
    pendingSetContent: null,
    openTabs: [],
    activeTabId: null,
    conversationId: null,
    pickModeActive: false,
  });
  useCanvasStore.getState().editorRef.current = null;
}

let actor: ReturnType<typeof createActor<typeof streamingMachine>>;

beforeEach(() => {
  vi.clearAllMocks();
  installRafQueue();
  resetCanvasStore();
  actor = createActor(streamingMachine, { input: {} });
  actor.start();
});

afterEach(() => {
  actor.stop();
  restoreRafQueue();
});

/**
 * Drive the machine through a synthetic html stream.
 * SEND -> STREAM_START -> TOOL_STARTING -> N x TOOL_INPUT_DELTA.
 * Returns the per-fragment growth of the active tab's htmlStreamingContent
 * (one sample per flushed frame) so callers can assert monotonic growth.
 */
function driveHtmlStream(opts: {
  toolId: string;
  title: string;
  html: string;
  fragments: number;
}): { contentSamples: string[]; fullJson: string } {
  const { toolId, title, html, fragments } = opts;
  const fullJson = buildHtmlToolInputJson(title, html);
  const parts = fragmentJson(fullJson, fragments);

  actor.send({ type: 'SEND', prompt: 'make me an html page' });
  actor.send({ type: 'STREAM_START', requestId: 'req-html-1', messageId: 'msg-html-1' });
  actor.send({ type: 'TOOL_STARTING', toolId, name: 'mcp__canvas__canvas' });

  const contentSamples: string[] = [];
  for (const partialJson of parts) {
    actor.send({ type: 'TOOL_INPUT_DELTA', toolId, toolName: 'mcp__canvas__canvas', partialJson });
    // Flush the rAF the store queued for THIS partial, then sample the tab.
    flushRaf();
    const tab = useCanvasStore
      .getState()
      .openTabs.find((t) => t.streamingToolId === toolId);
    if (tab) contentSamples.push(tab.htmlStreamingContent ?? '');
  }
  return { contentSamples, fullJson };
}

/** A completed canvas-html ToolItem carrying the AUTHORITATIVE full html. */
function makeCompletedHtmlTool(toolId: string, title: string, html: string): ToolItem {
  return {
    id: toolId,
    type: 'tool',
    timestamp: Date.now(),
    name: 'mcp__canvas__canvas',
    status: 'complete',
    isError: false,
    rawInput: { action: 'html', title, html },
  };
}

// ===========================================================================
// SCENARIO 1 — PROGRESSIVE STREAM: synthetic delta sequence drives the store +
// HtmlPreview through begin -> grow -> (interceptor) finalize.
// ===========================================================================

describe('SCENARIO 1 — synthetic input_json_delta stream -> progressive render -> finalize', () => {
  it('begins exactly one stream, grows htmlStreamingContent monotonically, and shows the gold chip', () => {
    const toolId = 'toolu_html_capstone_1';
    const title = 'Streaming Demo';
    const html = makeLargeHtmlBody();
    expect(html.length).toBeGreaterThan(1000); // DoD: ~1500-char artifact.

    const beginSpy = vi.spyOn(useCanvasStore.getState(), 'beginHtmlStream');

    const { contentSamples } = driveHtmlStream({ toolId, title, html, fragments: 12 });

    // ── beginHtmlStream fired exactly once across the whole stream. ──
    expect(beginSpy).toHaveBeenCalledTimes(1);
    expect(beginSpy).toHaveBeenCalledWith(toolId, title);

    // ── A streaming tab exists and carries the originating toolId. ──
    const tab = useCanvasStore
      .getState()
      .openTabs.find((t) => t.streamingToolId === toolId);
    expect(tab).toBeDefined();
    expect(tab!.htmlStreaming).toBe(true);
    expect(tab!.htmlContent).toBeNull(); // not committed until finalize.
    expect(isBufferPath(tab!.filePath)).toBe(true);
    expect(tab!.filePath.startsWith(BUFFER_PREFIX)).toBe(true);
    // The streaming tab is the active tab (HtmlPreview reads the active tab).
    expect(useCanvasStore.getState().activeTabId).toBe(tab!.id);

    // ── htmlStreamingContent grew MONOTONICALLY across rAF flushes. ──
    expect(contentSamples.length).toBeGreaterThan(2);
    for (let i = 1; i < contentSamples.length; i++) {
      expect(contentSamples[i].length).toBeGreaterThanOrEqual(
        contentSamples[i - 1].length,
      );
      // Each sample is a PREFIX of the next (pure append, no rewrite).
      expect(contentSamples[i].startsWith(contentSamples[i - 1])).toBe(true);
    }
    // It grew strictly overall (last is longer than first).
    expect(contentSamples[contentSamples.length - 1].length).toBeGreaterThan(
      contentSamples[0].length,
    );
    // The final streamed partial equals the authoritative html body.
    expect(contentSamples[contentSamples.length - 1]).toBe(html);
  });

  it('a mounted HtmlPreview shows the gold "Streaming…" chip during the stream and removes it on finalize, with NO duplicate tab', async () => {
    const toolId = 'toolu_html_capstone_2';
    const title = 'Streaming Demo';
    const html = makeLargeHtmlBody();

    // Begin the stream and grow it partway (open the streaming tab first).
    driveHtmlStream({ toolId, title, html, fragments: 10 });

    const streamingTab = useCanvasStore
      .getState()
      .openTabs.find((t) => t.streamingToolId === toolId)!;
    expect(streamingTab).toBeDefined();
    const tabCountDuringStream = useCanvasStore.getState().openTabs.length;
    expect(tabCountDuringStream).toBe(1);

    // ── Mount HtmlPreview over the live store (active tab = streaming tab). ──
    // (createElement, not JSX — this is a .ts spec per the task focus_paths.)
    render(createElement(HtmlPreview, { filePath: streamingTab.filePath }));

    // The gold "Streaming…" chip is present while htmlStreaming is true.
    await waitFor(() => {
      expect(screen.getByTestId('html-preview-streaming-chip')).toBeInTheDocument();
    });
    const chip = screen.getByTestId('html-preview-streaming-chip');
    expect(chip).toHaveTextContent('Streaming');
    // Token-only classes (orion-component-standards) — no raw Tailwind colors.
    expect(chip).toHaveClass('bg-orion-gold/20');
    expect(chip).toHaveClass('text-orion-gold');

    // The iframe renders the streaming partial. The fixture is a FULL
    // <!DOCTYPE html> document, which wrapWithLibraryTemplate passes through
    // verbatim (it never double-wraps a full document), so neither the streaming
    // (bridgeless) nor the finalize (bridge) wrap injects the OrionBridge
    // bootstrap for this content — the bridgeless-vs-bridge distinction is
    // exercised on the partial-body fixture in the dedicated test below.
    const iframeDuring = screen.getByTestId('html-preview-iframe');
    const srcDocDuring = iframeDuring.getAttribute('srcdoc') ?? '';
    expect(srcDocDuring).toContain('Progressive HTML Demo');
    // A full-document partial is never bridge-wrapped during streaming.
    expect(srcDocDuring).not.toContain('orion:bridge-bootstrap');

    // ── FINALIZE via the REAL interceptor complete-path (IMPL-035). ──
    // The completed canvas-html tool carries the AUTHORITATIVE full html. The
    // interceptor finds the streaming tab (by streamingToolId) and commits the
    // SAME tab — no duplicate tab, flags cleared, chip removed.
    const activityStream: ActivityItem[] = [
      makeCompletedHtmlTool(toolId, title, html),
    ];
    const finalizeSpy = vi.spyOn(
      useCanvasStore.getState(),
      'finalizeStreamingHtmlForTool',
    );
    const openSpy = vi.spyOn(useCanvasStore.getState(), 'openHtmlArtifact');

    act(() => {
      renderHook(() => useCanvasToolInterceptor(activityStream));
    });

    // The interceptor took the streaming-tab finalize branch (NOT the atomic
    // openHtmlArtifact fallback) — proving correct tool correlation.
    expect(finalizeSpy).toHaveBeenCalledTimes(1);
    expect(finalizeSpy).toHaveBeenCalledWith(toolId, html);
    expect(openSpy).not.toHaveBeenCalled();

    // ── Store: streaming flags cleared, authoritative html committed, SAME tab. ──
    const finalTabs = useCanvasStore.getState().openTabs;
    expect(finalTabs).toHaveLength(1); // NO duplicate tab.
    const finalTab = finalTabs[0];
    expect(finalTab.id).toBe(streamingTab.id); // SAME physical tab.
    expect(finalTab.htmlStreaming).toBe(false);
    expect(finalTab.htmlStreamingContent).toBeNull();
    expect(finalTab.streamingToolId).toBeNull();
    expect(finalTab.htmlContent).toBe(html); // authoritative full html committed.

    // ── HtmlPreview: chip removed; iframe now renders the committed artifact
    // (the authoritative full document, passed through verbatim). ──
    await waitFor(() => {
      expect(screen.queryByTestId('html-preview-streaming-chip')).toBeNull();
    });
    const iframeAfter = screen.getByTestId('html-preview-iframe');
    const finalSrcDoc = iframeAfter.getAttribute('srcdoc') ?? '';
    expect(finalSrcDoc).toContain('Progressive HTML Demo');
    // The committed full document is rendered in its entirety (the closing tag
    // proves the finalize swapped to the complete artifact, not a truncated
    // mid-stream partial).
    expect(finalSrcDoc).toContain('</html>');
    expect(finalSrcDoc).toContain('Generated incrementally.');
  });

  it('finalize of a PARTIAL-body html artifact bridge-wraps on finalize (bridgeless during stream, OrionBridge bootstrap on commit)', async () => {
    // A partial body (NOT a full <!DOCTYPE> document) DOES get wrapped by the
    // template — so this case exercises the bridgeless-during-stream vs
    // bridge-on-finalize distinction that the IMPL-036 contract guarantees.
    const toolId = 'toolu_html_partial_1';
    const title = 'Partial Body Demo';
    const partialBody = '<h1>Partial body artifact</h1><p>Rendered without a doctype.</p>';

    driveHtmlStream({ toolId, title, html: partialBody, fragments: 6 });

    const streamingTab = useCanvasStore
      .getState()
      .openTabs.find((t) => t.streamingToolId === toolId)!;
    render(createElement(HtmlPreview, { filePath: streamingTab.filePath }));

    await waitFor(() => {
      expect(screen.getByTestId('html-preview-streaming-chip')).toBeInTheDocument();
    });
    const srcDocDuring = screen
      .getByTestId('html-preview-iframe')
      .getAttribute('srcdoc') ?? '';
    expect(srcDocDuring).toContain('Partial body artifact');
    // Bridgeless during streaming — partial body wrapped WITHOUT the bridge.
    expect(srcDocDuring).not.toContain('orion:bridge-bootstrap');

    // Finalize via the real interceptor with the authoritative body.
    act(() => {
      renderHook(() =>
        useCanvasToolInterceptor([makeCompletedHtmlTool(toolId, title, partialBody)]),
      );
    });

    await waitFor(() => {
      expect(screen.queryByTestId('html-preview-streaming-chip')).toBeNull();
    });
    const finalSrcDoc = screen
      .getByTestId('html-preview-iframe')
      .getAttribute('srcdoc') ?? '';
    expect(finalSrcDoc).toContain('Partial body artifact');
    // FULL bridge render on finalize — the OrionBridge handshake IS injected now.
    expect(finalSrcDoc).toContain('orion:bridge-bootstrap');
  });

  it('the interceptor finalize is idempotent (no duplicate tab on a re-run of the same complete event)', () => {
    const toolId = 'toolu_html_capstone_3';
    const title = 'Streaming Demo';
    const html = makeLargeHtmlBody();

    driveHtmlStream({ toolId, title, html, fragments: 8 });
    const activityStream: ActivityItem[] = [
      makeCompletedHtmlTool(toolId, title, html),
    ];

    const { rerender } = renderHook(
      ({ stream }) => useCanvasToolInterceptor(stream),
      { initialProps: { stream: activityStream } },
    );
    // Re-run the same (already-processed) complete event — interceptor dedup
    // (processedRef) must skip it: still exactly one tab, still committed.
    act(() => {
      rerender({ stream: [...activityStream] });
    });

    const tabs = useCanvasStore.getState().openTabs;
    expect(tabs).toHaveLength(1);
    expect(tabs[0].htmlContent).toBe(html);
    expect(tabs[0].streamingToolId).toBeNull();
  });
});

// ===========================================================================
// SCENARIO 2 — NEGATIVE: a non-html canvas action drives ZERO html streaming.
// ===========================================================================

describe('SCENARIO 2 — negative: an open_file canvas action drives ZERO html streaming', () => {
  it('open_file input_json_delta fragments never call beginHtmlStream and open no streaming tab', () => {
    const toolId = 'toolu_file_1';
    const beginSpy = vi.spyOn(useCanvasStore.getState(), 'beginHtmlStream');
    const updateSpy = vi.spyOn(useCanvasStore.getState(), 'updateStreamingHtml');

    // A Canvas open_file tool-input JSON (NOT action='html').
    const fileJson = JSON.stringify({
      action: 'open_file',
      filePath: '/tmp/report.html',
    });
    const parts = fragmentJson(fileJson, 10);

    actor.send({ type: 'SEND', prompt: 'open a file' });
    actor.send({ type: 'STREAM_START', requestId: 'req-w-1', messageId: 'msg-w-1' });
    actor.send({ type: 'TOOL_STARTING', toolId, name: 'mcp__canvas__canvas' });
    for (const partialJson of parts) {
      actor.send({ type: 'TOOL_INPUT_DELTA', toolId, toolName: 'mcp__canvas__canvas', partialJson });
      flushRaf();
    }

    // ── The html gate in processHtmlStream rejected every delta. ──
    expect(beginSpy).not.toHaveBeenCalled();
    expect(updateSpy).not.toHaveBeenCalled();

    // No streaming tab was opened; the store has no html-stream state.
    const tabs = useCanvasStore.getState().openTabs;
    expect(tabs.find((t) => t.streamingToolId === toolId)).toBeUndefined();
    expect(tabs.every((t) => t.htmlStreaming === false)).toBe(true);
  });

  it('a mixed stream — open_file then a separate html tool — streams ONLY the html tool', () => {
    // First tool: open_file (must NOT stream).
    const fileId = 'toolu_file_2';
    const fileJson = JSON.stringify({ action: 'open_file', filePath: '/tmp/report.html' });
    actor.send({ type: 'SEND', prompt: 'file then html' });
    actor.send({ type: 'STREAM_START', requestId: 'req-mix-1', messageId: 'msg-mix-1' });
    actor.send({ type: 'TOOL_STARTING', toolId: fileId, name: 'mcp__canvas__canvas' });
    for (const partialJson of fragmentJson(fileJson, 6)) {
      actor.send({ type: 'TOOL_INPUT_DELTA', toolId: fileId, partialJson });
      flushRaf();
    }
    expect(
      useCanvasStore.getState().openTabs.find((t) => t.streamingToolId === fileId),
    ).toBeUndefined();

    // Second tool: html (must stream, on its own tab).
    const htmlId = 'toolu_html_4';
    const html = makeLargeHtmlBody();
    const htmlJson = buildHtmlToolInputJson('Mixed Demo', html);
    actor.send({ type: 'TOOL_STARTING', toolId: htmlId, name: 'mcp__canvas__canvas' });
    for (const partialJson of fragmentJson(htmlJson, 10)) {
      actor.send({ type: 'TOOL_INPUT_DELTA', toolId: htmlId, partialJson });
      flushRaf();
    }

    const htmlTab = useCanvasStore
      .getState()
      .openTabs.find((t) => t.streamingToolId === htmlId);
    expect(htmlTab).toBeDefined();
    expect(htmlTab!.htmlStreaming).toBe(true);
    expect(htmlTab!.htmlStreamingContent).toBe(html);
    // Exactly one streaming tab (open_file opened none).
    expect(
      useCanvasStore.getState().openTabs.filter((t) => t.streamingToolId != null),
    ).toHaveLength(1);
  });
});

// ===========================================================================
// SCENARIO 3 — ATOMIC / Pi FALLBACK PARITY: a complete html tool with NO prior
// stream still opens the artifact via openHtmlArtifact (the Pi / no-deltas path
// must keep working unchanged — preserved-subsystem invariant).
// ===========================================================================

describe('SCENARIO 3 — atomic fallback: a complete html tool with no prior stream opens via openHtmlArtifact', () => {
  it('opens the artifact atomically (Pi / no-input-delta path) — finalizeStreamingHtmlForTool is NOT used', () => {
    const toolId = 'toolu_atomic_1';
    const title = 'Atomic Demo';
    const html = makeLargeHtmlBody();

    // No machine stream ran for this toolId — there is no streaming tab.
    expect(
      useCanvasStore.getState().openTabs.find((t) => t.streamingToolId === toolId),
    ).toBeUndefined();

    const finalizeSpy = vi.spyOn(
      useCanvasStore.getState(),
      'finalizeStreamingHtmlForTool',
    );
    const openSpy = vi.spyOn(useCanvasStore.getState(), 'openHtmlArtifact');

    const activityStream: ActivityItem[] = [
      makeCompletedHtmlTool(toolId, title, html),
    ];
    act(() => {
      renderHook(() => useCanvasToolInterceptor(activityStream));
    });

    // The atomic path: openHtmlArtifact (not the streaming finalize).
    expect(openSpy).toHaveBeenCalledTimes(1);
    expect(openSpy).toHaveBeenCalledWith(html, title);
    expect(finalizeSpy).not.toHaveBeenCalled();

    // A single committed, non-streaming artifact tab.
    const tabs = useCanvasStore.getState().openTabs;
    expect(tabs).toHaveLength(1);
    expect(tabs[0].htmlContent).toBe(html);
    expect(tabs[0].htmlStreaming).toBe(false);
    expect(tabs[0].streamingToolId).toBeNull();
  });
});
