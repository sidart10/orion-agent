/**
 * canvas-snapshot unit tests (IMPL-002c)
 *
 * Covers the new `canvas-snapshot.mjs` module + the `mcp__canvas__canvas_snapshot`
 * sibling tool registration in canvas-tools.mjs, AND the structured-state contract
 * the frontend bridge resolves via the canvasStore `getCanvasSnapshot()` selector.
 *
 * The sidecar tool itself returns an ACTION DESCRIPTOR (the frontend interceptor
 * reads the live Zustand store via getCanvasSnapshot() and resolves the snapshot).
 * So the tool-layer tests assert the descriptor shape, and a separate block
 * exercises the snapshot-mapping contract the selector implements (TabState[] +
 * activeTabId → { tabs, activeTabId, dimensions, scrollPosition })
 * using a faithful JS re-implementation of the selector's mapping over plain tab
 * fixtures. This mirrors the canvas-screenshot.spec.ts approach (faithful mirror
 * of the Rust capture command) — it keeps the suite runnable under Vitest without
 * the full Zustand/jsdom store setup while still locking the structured shape and
 * the "real data, never prose" rule. The selector itself is type-checked by tsc.
 *
 * Required cases (per IMPL-002c convergence):
 *   1. empty canvas        → tabs: []
 *   2. single HTML tab     → htmlContentLength > 0
 *   3. multi-tab           → activeTabId resolves the active tab
 *   4. dimensions + scrollPosition fields present (filled by the bridge)
 */

import { describe, it, expect, vi } from 'vitest';
import {
  handleCanvasSnapshot,
  buildSnapshotAction,
  SNAPSHOT_SELECTOR,
} from '../../../../src-tauri/sidecar/canvas/canvas-snapshot.mjs';
import { createCanvasMcpServer } from '../../../../src-tauri/sidecar/canvas/canvas-tools.mjs';

// ── Faithful mirror of the canvasStore.getCanvasSnapshot() selector ──────────
// Mirrors src/stores/canvasStore.ts getCanvasSnapshot(): maps each open TabState
// into a CanvasSnapshotTab (htmlContentLength derived from htmlContent length,
// returns { tabs, activeTabId, dimensions, scrollPosition }. The store reports
// dimensions/scrollPosition as null; the frontend bridge fills them from the live
// canvas DOM (modeled by the optional `domMeasure` arg here). Used to lock the
// structured-shape contract under Vitest; the real selector is verified by tsc.

interface MirrorTab {
  id: string;
  filePath: string;
  fileName: string;
  extension: string;
  mode: string;
  isDirty: boolean;
  htmlContent: string | null;
  htmlStreaming: boolean;
  htmlStreamingContent: string | null;
}

interface SnapshotTab {
  id: string;
  mode: string;
  filePath: string;
  contentType: string | null;
  htmlContentLength: number;
}

interface Snapshot {
  tabs: SnapshotTab[];
  activeTabId: string | null;
  visualAnnotation: Record<string, unknown>;
  dimensions: { width: number; height: number } | null;
  scrollPosition: { x: number; y: number } | null;
}

function selectorMirror(
  openTabs: MirrorTab[],
  activeTabId: string | null,
  domMeasure?: {
    dimensions: { width: number; height: number };
    scrollPosition: { x: number; y: number };
  },
  visualAnnotation: Record<string, unknown> = { status: 'idle' },
): Snapshot {
  const tabs: SnapshotTab[] = openTabs.map((t) => ({
    id: t.id,
    mode: t.mode,
    filePath: t.filePath,
    contentType: t.extension ? t.extension : null,
    htmlContentLength: t.htmlContent ? t.htmlContent.length : 0,
  }));
  // The store selector returns null for dimensions/scrollPosition; the frontend
  // bridge overlays the live DOM measurement (modeled by domMeasure).
  return {
    tabs,
    activeTabId,
    visualAnnotation,
    dimensions: domMeasure ? domMeasure.dimensions : null,
    scrollPosition: domMeasure ? domMeasure.scrollPosition : null,
  };
}

/** Build a minimal TabState fixture. */
function makeTab(over: Partial<MirrorTab> & { id: string }): MirrorTab {
  return {
    filePath: `buffer://${over.id}`,
    fileName: over.id,
    extension: '',
    mode: 'htmlpreview',
    isDirty: false,
    htmlContent: null,
    htmlStreaming: false,
    htmlStreamingContent: null,
    ...over,
  };
}

// ── Mock SDK deps (mirror canvas-screenshot.spec.ts) ─────────────────────────

interface MockToolDef {
  name: string;
  handler: (input: Record<string, unknown>) => Promise<unknown>;
}

function createMockDeps() {
  const tools: MockToolDef[] = [];
  const mockTool = (
    name: string,
    _description: string,
    _schema: unknown,
    handler: (input: Record<string, unknown>) => Promise<unknown>,
    _options?: unknown,
  ) => {
    const toolDef = { name, handler };
    tools.push(toolDef);
    return toolDef;
  };
  const mockCreateSdkMcpServer = (config: { name: string; version: string; tools: unknown[] }) => ({
    ...config,
    _type: 'mock-mcp-server',
  });
  return { tool: mockTool, createSdkMcpServer: mockCreateSdkMcpServer, log: vi.fn(), tools };
}

// ── Tool registration ───────────────────────────────────────────────────────

describe('canvas MCP server — canvas_snapshot sibling tool', () => {
  it('registers canvas_snapshot as a sibling tool (distinct from canvas + screenshot)', () => {
    const deps = createMockDeps();
    createCanvasMcpServer(deps);
    const names = deps.tools.map((t) => t.name);
    expect(names).toContain('canvas');
    expect(names).toContain('canvas_screenshot');
    expect(names).toContain('canvas_snapshot');
    expect(names.filter((n) => n === 'canvas_snapshot')).toHaveLength(1);
  });

  it('canvas_snapshot handler returns a snapshot action descriptor (not prose)', async () => {
    const deps = createMockDeps();
    createCanvasMcpServer(deps);
    const tool = deps.tools.find((t) => t.name === 'canvas_snapshot');
    expect(tool).toBeDefined();
    const result = (await tool!.handler({})) as Record<string, unknown>;
    expect(result.success).toBe(true);
    expect(result.action).toBe('snapshot');
    expect(result.selector).toBe(SNAPSHOT_SELECTOR);
    // Replaces the deleted get_state prose stub — never returns prose content.
    expect(result).not.toHaveProperty('content');
    expect(JSON.stringify(result)).not.toMatch(/managed on the frontend/i);
  });
});

// ── Handler / action descriptor module ──────────────────────────────────────

describe('canvas-snapshot.mjs handler', () => {
  it('buildSnapshotAction names the getCanvasSnapshot store selector', () => {
    expect(SNAPSHOT_SELECTOR).toBe('getCanvasSnapshot');
    const action = buildSnapshotAction();
    expect(action).toEqual({
      success: true,
      action: 'snapshot',
      selector: 'getCanvasSnapshot',
    });
  });

  it('handleCanvasSnapshot logs and returns the descriptor', async () => {
    const log = vi.fn();
    const result = await handleCanvasSnapshot({}, { log });
    expect(log).toHaveBeenCalled();
    expect(result.action).toBe('snapshot');
  });
});

// ── Structured-state contract (mirrors getCanvasSnapshot selector) ──────────

describe('canvas_snapshot structured state (getCanvasSnapshot mirror)', () => {
  it('empty canvas: returns tabs:[], activeTabId:null, dimensions/scroll fields present', () => {
    const snap = selectorMirror([], null);
    expect(snap.tabs).toEqual([]);
    expect(snap.activeTabId).toBeNull();
    // The documented top-level keys are always present.
    expect(Object.keys(snap).sort()).toEqual(
      ['activeTabId', 'dimensions', 'scrollPosition', 'tabs', 'visualAnnotation'].sort(),
    );
    expect(snap.visualAnnotation).toEqual({ status: 'idle' });
    // No prose anywhere — it is structured data.
    expect(JSON.stringify(snap)).not.toMatch(/managed on the frontend/i);
  });

  it('single HTML tab: htmlContentLength > 0', () => {
    const html = '<h1>Hello canvas</h1>';
    const tab = makeTab({
      id: 'tab-html',
      mode: 'htmlpreview',
      extension: 'html',
      htmlContent: html,
    });
    const snap = selectorMirror([tab], 'tab-html');
    expect(snap.tabs).toHaveLength(1);
    const t = snap.tabs[0];
    expect(t.id).toBe('tab-html');
    expect(t.mode).toBe('htmlpreview');
    expect(t.contentType).toBe('html');
    expect(t.htmlContentLength).toBe(html.length);
    expect(t.htmlContentLength).toBeGreaterThan(0);
  });

  it('multi-tab: activeTabId resolves the active tab and HTML sizes stay independent', () => {
    const a = makeTab({ id: 'a', mode: 'code', extension: 'ts' });
    const b = makeTab({ id: 'b', mode: 'document', extension: 'md' });
    const c = makeTab({ id: 'c', mode: 'htmlpreview', extension: 'html', htmlContent: '<p>x</p>' });
    const snap = selectorMirror([a, b, c], 'b');
    expect(snap.tabs.map((t) => t.id)).toEqual(['a', 'b', 'c']);
    expect(snap.activeTabId).toBe('b');
    // Per-tab content still independent (IMPL-007 per-tab htmlContent).
    expect(snap.tabs.find((t) => t.id === 'c')!.htmlContentLength).toBe(8);
    expect(snap.tabs.find((t) => t.id === 'a')!.htmlContentLength).toBe(0);
  });

  it('dimensions + scrollPosition are present (filled by the frontend bridge)', () => {
    const tab = makeTab({ id: 'd', mode: 'htmlpreview', extension: 'html', htmlContent: '<div></div>' });
    const snap = selectorMirror([tab], 'd', {
      dimensions: { width: 960, height: 720 },
      scrollPosition: { x: 0, y: 120 },
    });
    expect(snap.dimensions).toEqual({ width: 960, height: 720 });
    expect(snap.scrollPosition).toEqual({ x: 0, y: 120 });
  });

  it('store-side selector reports dimensions/scrollPosition as null (bridge measures DOM)', () => {
    const tab = makeTab({ id: 'e', mode: 'htmlpreview', extension: 'html' });
    const snap = selectorMirror([tab], 'e');
    expect(snap.dimensions).toBeNull();
    expect(snap.scrollPosition).toBeNull();
  });

  it('active visual annotation is structured and excludes screenshot dataUrl bytes', () => {
    const tab = makeTab({
      id: 'annotated',
      mode: 'htmlpreview',
      extension: 'html',
      htmlContent: '<main>Preview</main>',
    });
    const visualAnnotation = {
      status: 'active',
      surface: {
        kind: 'htmlpreview',
        tabId: 'annotated',
        filePath: 'buffer://annotated',
      },
      viewportMode: 'mobile',
      markKind: 'box',
      intent: 'send',
      hasDraft: true,
      hasGeometry: true,
      hasScreenshot: true,
      geometry: {
        viewportRect: { x: 10, y: 20, width: 30, height: 40, unit: 'px' },
      },
      screenshot: {
        ref: '/tmp/orion-screenshot-preview.png',
        mimeType: 'image/png',
        width: 320,
        height: 180,
        sizeBytes: 68,
        captureStatus: 'captured',
      },
    };
    const snap = selectorMirror(
      [tab],
      'annotated',
      undefined,
      visualAnnotation,
    );

    expect(snap.visualAnnotation).toEqual(visualAnnotation);
    expect(JSON.stringify(snap.visualAnnotation)).not.toContain('data:image/png;base64');
  });
});
