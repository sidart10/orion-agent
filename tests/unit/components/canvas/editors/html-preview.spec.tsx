/**
 * HtmlPreview Component Tests
 */

import { describe, test, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, act, fireEvent, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { useCanvasStore, BUFFER_PREFIX, type TabState } from '@/stores/canvasStore';

const mockReadTextFile = vi.fn();
const mockOpenPath = vi.fn();
const mockCaptureVisualAnnotationElementPng = vi.fn();

// Mock Tauri APIs
vi.mock('@tauri-apps/plugin-fs', () => ({
  readTextFile: (...args: unknown[]) => mockReadTextFile(...args),
}));

vi.mock('@tauri-apps/plugin-opener', () => ({
  openPath: (...args: unknown[]) => mockOpenPath(...args),
}));

// HtmlPreview calls useRouter() — without a mounted app router the hook throws
// "invariant expected app router to be mounted" in jsdom.
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));

// IMPL-036 streaming tests exercise the artifact wrap path (resolveLocalMediaSrcs
// imports convertFileSrc). Stub it so a local-media src — if any — resolves
// deterministically; the streaming partials below carry no media so this is only
// a safety net for module-import determinism.
vi.mock('@tauri-apps/api/core', () => ({
  convertFileSrc: (path: string) => `asset://localhost/${path}`,
}));

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('@/lib/canvas/visual-annotation-capture', () => ({
  captureVisualAnnotationElementPng: (...args: unknown[]) =>
    mockCaptureVisualAnnotationElementPng(...args),
}));

vi.mock('@/lib/path-service', () => ({
  isPathServiceReady: vi.fn(() => true),
  getOrionRoot: () => '/Users/test/Orion/vaults/uid123',
}));

import HtmlPreview from '@/components/canvas/editors/HtmlPreview';

describe('HtmlPreview', () => {
  const testPath = '/Users/test/slide-deck.html';
  const testHtml = '<html><body><h1>Hello World</h1></body></html>';

  beforeEach(() => {
    vi.clearAllMocks();
    mockReadTextFile.mockResolvedValue(testHtml);
  });

  test('shows loading indicator while reading file', () => {
    // Never resolve the read — stays in loading
    mockReadTextFile.mockReturnValue(new Promise(() => {}));
    render(<HtmlPreview filePath={testPath} />);
    // Iframe should not be present while loading
    expect(screen.queryByTestId('html-preview-iframe')).toBeNull();
  });

  test('renders iframe with srcdoc after file loads', async () => {
    render(<HtmlPreview filePath={testPath} />);
    await waitFor(() => {
      expect(screen.getByTestId('html-preview-iframe')).toBeInTheDocument();
    });
    const iframe = screen.getByTestId('html-preview-iframe');
    // The finalized artifact wrap injects the visual-annotation-capture script
    // into the body, so the srcdoc is no longer byte-identical to the source —
    // assert the rendered file content is present instead.
    expect(iframe.getAttribute('srcdoc')).toContain('<h1>Hello World</h1>');
  });

  test('iframe has sandbox="allow-scripts" attribute (IMPL-020 dropped allow-same-origin for a true cross-origin sandbox)', async () => {
    render(<HtmlPreview filePath={testPath} />);
    await waitFor(() => {
      expect(screen.getByTestId('html-preview-iframe')).toBeInTheDocument();
    });
    const iframe = screen.getByTestId('html-preview-iframe');
    expect(iframe).toHaveAttribute('sandbox', 'allow-scripts');
  });

  test('shows toolbar with refresh and open-in-browser buttons', () => {
    render(<HtmlPreview filePath={testPath} />);
    expect(screen.getByLabelText('Refresh')).toBeInTheDocument();
    expect(screen.getByLabelText('Open in browser')).toBeInTheDocument();
  });

  test('uses Orion v3 pill chrome for preview file actions', () => {
    render(<HtmlPreview filePath={testPath} />);
    const refresh = screen.getByLabelText('Refresh');
    expect(refresh).toHaveClass('rounded-pill');
    expect(refresh.closest('[role="toolbar"]')).toHaveClass('rounded-pill');
  });

  test('shows "HTML Preview" label in toolbar', () => {
    render(<HtmlPreview filePath={testPath} />);
    expect(screen.getByText('HTML Preview')).toBeInTheDocument();
  });

  test('shows error state on file read failure', async () => {
    mockReadTextFile.mockRejectedValue(new Error('File not found'));
    render(<HtmlPreview filePath={testPath} />);
    await waitFor(() => {
      expect(screen.getByText('HTML file not found')).toBeInTheDocument();
    });
    expect(
      screen.getByText('slide-deck.html is not at the path this link opened.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Technical details')).toBeInTheDocument();
    expect(screen.queryByText(/Failed to load HTML file/)).toBeNull();
    expect(screen.getByText('Open in default browser')).toBeInTheDocument();
    // Iframe should not be rendered on error
    expect(screen.queryByTestId('html-preview-iframe')).toBeNull();
  });

  test('reads file from provided filePath', async () => {
    render(<HtmlPreview filePath={testPath} />);
    await waitFor(() => {
      expect(mockReadTextFile).toHaveBeenCalledWith(testPath);
    });
  });

  test('open in browser uses openPath()', async () => {
    render(<HtmlPreview filePath={testPath} />);
    const { fireEvent } = await import('@testing-library/react');
    fireEvent.click(screen.getByLabelText('Open in browser'));
    await waitFor(() => {
      expect(mockOpenPath).toHaveBeenCalledWith(testPath);
    });
  });
});

/**
 * IMPL-036 — progressive HTML streaming reader + gold "Streaming…" chip.
 *
 * HtmlPreview consumes the per-tab streaming state set by the IMPL-013/034 store
 * sink: while `htmlStreaming` is true it renders `htmlStreamingContent` via a
 * BRIDGELESS wrap (so a per-frame srcDoc reload does not re-handshake the
 * opaque-origin OrionBridge ~60x/sec). On finalize it swaps to the committed
 * `htmlContent` via the FULL bridge wrap. The iframe key is unchanged
 * (`${filePath}-${refreshKey}-${isDark}`) so partials re-render the SAME element.
 */
describe('HtmlPreview — IMPL-036 streaming', () => {
  // A buffer:// path is required for artifact mode (isBufferPath gate).
  const streamingPath = `${BUFFER_PREFIX}html-artifact-stream-1`;
  const tabId = 'tab-stream-1';

  /** Seed the store with a single htmlpreview artifact tab in a given state. */
  function seedTab(overrides: Partial<TabState>): void {
    const tab: TabState = {
      id: tabId,
      filePath: streamingPath,
      fileName: 'HTML Artifact',
      extension: 'html',
      mode: 'htmlpreview',
      isDirty: false,
      htmlContent: null,
      htmlStreaming: false,
      htmlStreamingContent: null,
      streamingToolId: null,
      ...overrides,
    };
    useCanvasStore.setState({
      isCanvasOpen: true,
      mode: 'htmlpreview',
      openTabs: [tab],
      activeTabId: tabId,
      conversationId: null,
    });
  }

  /** Mutate the active streaming tab's per-tab fields (simulates a store frame). */
  function patchTab(overrides: Partial<TabState>): void {
    act(() => {
      useCanvasStore.setState((state) => ({
        openTabs: state.openTabs.map((t) => (t.id === tabId ? { ...t, ...overrides } : t)),
      }));
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    // Reset the relevant slice of the store before each streaming test.
    useCanvasStore.setState({
      isCanvasOpen: false,
      mode: null,
      openTabs: [],
      activeTabId: null,
      conversationId: null,
      pickModeActive: false,
    });
  });

  test('gold "Streaming…" chip shows when htmlStreaming is true', async () => {
    seedTab({ htmlStreaming: true, htmlStreamingContent: '<h1>Partial</h1>' });
    render(<HtmlPreview filePath={streamingPath} />);
    await waitFor(() => {
      expect(screen.getByTestId('html-preview-streaming-chip')).toBeInTheDocument();
    });
    const chip = screen.getByTestId('html-preview-streaming-chip');
    expect(chip).toHaveTextContent('Streaming');
    // Token-only classes (orion-component-standards) — no raw Tailwind colors.
    expect(chip).toHaveClass('bg-orion-gold/20');
    expect(chip).toHaveClass('text-orion-gold');
    expect(chip).toHaveClass('pointer-events-none');
  });

  test('chip is hidden when htmlStreaming is false (finalized artifact)', async () => {
    seedTab({ htmlStreaming: false, htmlContent: '<h1>Final</h1>' });
    render(<HtmlPreview filePath={streamingPath} />);
    await waitFor(() => {
      expect(screen.getByTestId('html-preview-iframe')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('html-preview-streaming-chip')).toBeNull();
  });

  test('progressive htmlStreamingContent updates the iframe srcDoc', async () => {
    seedTab({ htmlStreaming: true, htmlStreamingContent: '<h1>First</h1>' });
    render(<HtmlPreview filePath={streamingPath} />);
    await waitFor(() => {
      expect(screen.getByTestId('html-preview-iframe')).toBeInTheDocument();
    });
    const srcDoc1 = screen.getByTestId('html-preview-iframe').getAttribute('srcdoc');
    expect(srcDoc1).toContain('<h1>First</h1>');

    // A later streamed partial updates the SAME tab's streaming content.
    patchTab({ htmlStreamingContent: '<h1>First</h1><p>Second</p>' });
    await waitFor(() => {
      const srcDoc2 = screen.getByTestId('html-preview-iframe').getAttribute('srcdoc');
      expect(srcDoc2).toContain('<p>Second</p>');
    });
  });

  test('streaming partial uses the BRIDGELESS wrap (no OrionBridge handshake script)', async () => {
    seedTab({ htmlStreaming: true, htmlStreamingContent: '<h1>Partial</h1>' });
    render(<HtmlPreview filePath={streamingPath} />);
    await waitFor(() => {
      expect(screen.getByTestId('html-preview-iframe')).toBeInTheDocument();
    });
    const srcDoc = screen.getByTestId('html-preview-iframe').getAttribute('srcdoc');
    // Library + theme template is present (bridgeless still wraps libraries).
    expect(srcDoc).toContain('cdn.tailwindcss.com');
    // But the OrionBridge handshake bootstrap is NOT injected during streaming.
    expect(srcDoc).not.toContain('orion:bridge-bootstrap');
    expect(srcDoc).not.toContain('orion:comlink-port');
  });

  test('R4: streaming srcDoc does NOT run resolveLocalMediaSrcs (relative src stays un-rewritten until finalize)', async () => {
    // A relative <img src> would be rewritten to asset://... by
    // resolveLocalMediaSrcs (convertFileSrc mock). During streaming we skip that
    // pass, so the raw relative path must survive verbatim in the srcDoc.
    const relativeImg = '<img src="media/pic.png" alt="x">';
    seedTab({ htmlStreaming: true, htmlStreamingContent: relativeImg });
    render(<HtmlPreview filePath={streamingPath} />);
    await waitFor(() => {
      expect(screen.getByTestId('html-preview-iframe')).toBeInTheDocument();
    });
    const streamingSrcDoc = screen.getByTestId('html-preview-iframe').getAttribute('srcdoc')!;
    // Un-rewritten during streaming: the relative path survives, no asset:// URL.
    expect(streamingSrcDoc).toContain('src="media/pic.png"');
    expect(streamingSrcDoc).not.toContain('asset://localhost/');

    // On finalize, the full-bridge branch runs resolveLocalMediaSrcs — the
    // relative src is now rewritten through the convertFileSrc asset protocol.
    patchTab({
      htmlContent: relativeImg,
      htmlStreaming: false,
      htmlStreamingContent: null,
      streamingToolId: null,
    });
    await waitFor(() => {
      expect(screen.queryByTestId('html-preview-streaming-chip')).toBeNull();
    });
    const finalSrcDoc = screen.getByTestId('html-preview-iframe').getAttribute('srcdoc')!;
    // Rewritten on finalize (the resolveLocalMediaSrcs pass now runs).
    expect(finalSrcDoc).toContain('asset://localhost/');
    expect(finalSrcDoc).not.toContain('src="media/pic.png"');
  });

  test('finalize swaps to the full (bridge) render without remounting the iframe element', async () => {
    seedTab({ htmlStreaming: true, htmlStreamingContent: '<h1>Streaming body</h1>' });
    render(<HtmlPreview filePath={streamingPath} />);
    await waitFor(() => {
      expect(screen.getByTestId('html-preview-iframe')).toBeInTheDocument();
    });
    const iframeBefore = screen.getByTestId('html-preview-iframe');
    const streamingSrcDoc = iframeBefore.getAttribute('srcdoc');
    // Bridgeless during streaming.
    expect(streamingSrcDoc).not.toContain('orion:bridge-bootstrap');

    // Finalize: commit htmlContent + clear streaming flags (mirrors the store's
    // finalizeStreamingHtmlForTool). The iframe KEY does not include streaming
    // state, so React reuses the same DOM node.
    patchTab({
      htmlContent: '<h1>Final body</h1>',
      htmlStreaming: false,
      htmlStreamingContent: null,
      streamingToolId: null,
    });

    await waitFor(() => {
      expect(screen.queryByTestId('html-preview-streaming-chip')).toBeNull();
    });
    const iframeAfter = screen.getByTestId('html-preview-iframe');
    // SAME element across the streaming -> finalize transition (no remount).
    expect(iframeAfter).toBe(iframeBefore);
    const finalSrcDoc = iframeAfter.getAttribute('srcdoc');
    expect(finalSrcDoc).toContain('<h1>Final body</h1>');
    // Full bridge render on finalize — the OrionBridge handshake IS injected now.
    expect(finalSrcDoc).toContain('orion:bridge-bootstrap');
  });
});

describe('HtmlPreview — visual annotation overlay', () => {
  const annotationPath = `${BUFFER_PREFIX}html-annotation-1`;
  const tabId = 'tab-annotation-1';

  function seedAnnotationTab(): void {
    const tab: TabState = {
      id: tabId,
      filePath: annotationPath,
      fileName: 'HTML Annotation',
      extension: 'html',
      mode: 'htmlpreview',
      isDirty: false,
      htmlContent: '<main><h1>Annotate me</h1></main>',
      htmlStreaming: false,
      htmlStreamingContent: null,
      streamingToolId: null,
    };
    useCanvasStore.setState({
      isCanvasOpen: true,
      mode: 'htmlpreview',
      openTabs: [tab],
      activeTabId: tabId,
      activeFile: {
        filePath: annotationPath,
        fileName: 'HTML Annotation',
        extension: 'html',
      },
      conversationId: 'conversation-annotation',
      visualAnnotation: { status: 'idle' },
      pickModeActive: false,
      lastSelection: null,
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    useCanvasStore.getState().reset();
    mockCaptureVisualAnnotationElementPng.mockResolvedValue(null);
    seedAnnotationTab();
  });

  test('records viewport-relative box geometry and fallback screenshot metadata when capture is unavailable', async () => {
    expect(useCanvasStore.getState().enterVisualAnnotationMode()).toBe(true);

    render(<HtmlPreview filePath={annotationPath} />);

    const layer = await screen.findByTestId('html-preview-annotation-layer');
    expect(layer).toHaveAttribute('data-visual-annotation-chrome', 'true');
    vi.spyOn(layer, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 300,
      bottom: 200,
      width: 300,
      height: 200,
      toJSON: () => ({}),
    });

    fireEvent.pointerDown(layer, {
      clientX: 10,
      clientY: 20,
      button: 0,
      pointerId: 1,
    });
    fireEvent.pointerMove(layer, {
      clientX: 110,
      clientY: 80,
      pointerId: 1,
    });
    fireEvent.pointerUp(layer, {
      clientX: 110,
      clientY: 80,
      pointerId: 1,
    });

    await waitFor(() => {
      const state = useCanvasStore.getState().visualAnnotation;
      expect(state.status).toBe('active');
      if (state.status !== 'active') return;
      expect(state.draft?.geometry).toEqual({
        viewportRect: { x: 10, y: 20, width: 100, height: 60, unit: 'px' },
      });
      expect(state.draft?.screenshot?.captureStatus).toBe('fallback');
      expect(state.draft?.screenshot?.dataUrl).toBeUndefined();
    });
  });

  test('records host-backed screenshot metadata for a marked preview', async () => {
    mockCaptureVisualAnnotationElementPng.mockResolvedValue({
      ref: '/tmp/orion-screenshot-preview.png',
      dataUrl: 'data:image/png;base64,QUJD',
      mimeType: 'image/png',
      width: 300,
      height: 200,
      sizeBytes: 68,
      capturedAt: '2026-06-20T12:00:00.000Z',
      captureStatus: 'captured',
    });
    expect(useCanvasStore.getState().enterVisualAnnotationMode()).toBe(true);

    render(<HtmlPreview filePath={annotationPath} />);

    const layer = await screen.findByTestId('html-preview-annotation-layer');
    vi.spyOn(layer, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 300,
      bottom: 200,
      width: 300,
      height: 200,
      toJSON: () => ({}),
    });

    fireEvent.pointerDown(layer, {
      clientX: 10,
      clientY: 20,
      button: 0,
      pointerId: 1,
    });
    fireEvent.pointerMove(layer, {
      clientX: 110,
      clientY: 80,
      pointerId: 1,
    });
    fireEvent.pointerUp(layer, {
      clientX: 110,
      clientY: 80,
      pointerId: 1,
    });

    await waitFor(() => {
      const state = useCanvasStore.getState().visualAnnotation;
      expect(state.status).toBe('active');
      if (state.status !== 'active') return;
      expect(state.draft?.screenshot).toMatchObject({
        ref: '/tmp/orion-screenshot-preview.png',
        dataUrl: 'data:image/png;base64,QUJD',
        mimeType: 'image/png',
        width: 300,
        height: 200,
        sizeBytes: 68,
        captureStatus: 'captured',
      });
    });
    expect(mockCaptureVisualAnnotationElementPng).toHaveBeenCalled();
  });

  test('captures the current preview from the screenshot toolbar button', async () => {
    mockCaptureVisualAnnotationElementPng.mockResolvedValue({
      ref: '/tmp/orion-screenshot-toolbar.png',
      dataUrl: 'data:image/png;base64,QUJD',
      mimeType: 'image/png',
      width: 300,
      height: 200,
      sizeBytes: 68,
      capturedAt: '2026-06-20T12:00:00.000Z',
      captureStatus: 'captured',
    });

    render(<HtmlPreview filePath={annotationPath} />);

    await waitFor(() => {
      expect(screen.getByTestId('html-preview-iframe')).toBeInTheDocument();
    });
    const screenshotButton = screen.getByLabelText('Screenshot');
    expect(screenshotButton).not.toBeDisabled();

    fireEvent.click(screenshotButton);

    await waitFor(() => {
      const state = useCanvasStore.getState().visualAnnotation;
      expect(state.status).toBe('active');
      if (state.status !== 'active') return;
      expect(state.markKind).toBe('box');
      expect(state.intent).toBe('stage');
      expect(state.draft?.screenshot).toMatchObject({
        ref: '/tmp/orion-screenshot-toolbar.png',
        dataUrl: 'data:image/png;base64,QUJD',
        captureStatus: 'captured',
      });
    });
    expect(mockCaptureVisualAnnotationElementPng).toHaveBeenCalledTimes(1);
  });

  test('renders a single selected mobile viewport', async () => {
    useCanvasStore.getState().setHtmlPreviewViewportMode('mobile');

    render(<HtmlPreview filePath={annotationPath} />);

    await waitFor(() => {
      expect(screen.getByTestId('html-preview-iframe')).toBeInTheDocument();
    });
    expect(screen.getByTestId('html-preview-viewport-stage')).toHaveAttribute(
      'data-active-viewport',
      'mobile',
    );
    expect(screen.getByTestId('html-preview-viewport-mobile')).toHaveStyle({
      width: '390px',
    });
    expect(screen.queryByTestId('html-preview-viewport-desktop')).toBeNull();
  });

  test('zooms the active HTML preview without remounting the iframe', async () => {
    render(<HtmlPreview filePath={annotationPath} />);

    await waitFor(() => {
      expect(screen.getByTestId('html-preview-iframe')).toBeInTheDocument();
    });
    const iframeBefore = screen.getByTestId('html-preview-iframe');

    fireEvent.click(screen.getByLabelText('100%'));

    expect(screen.getByLabelText('125%')).toBeInTheDocument();
    const iframeAfter = screen.getByTestId('html-preview-iframe');
    expect(iframeAfter).toBe(iframeBefore);
    expect(screen.getByTestId('html-preview-zoom-surface')).toHaveStyle({
      width: '125%',
      height: '125%',
    });
    expect(iframeAfter).toHaveStyle({
      width: '80%',
      height: '80%',
      transform: 'scale(1.25)',
      transformOrigin: 'top left',
    });
  });

  test('renders compare mode with one active annotation viewport', async () => {
    useCanvasStore.getState().setHtmlPreviewCompareMode(true);
    useCanvasStore.getState().setHtmlPreviewViewportMode('tablet');
    expect(useCanvasStore.getState().enterVisualAnnotationMode()).toBe(true);

    render(<HtmlPreview filePath={annotationPath} />);

    await waitFor(() => {
      expect(screen.getByTestId('html-preview-iframe')).toBeInTheDocument();
    });
    const desktop = screen.getByTestId('html-preview-viewport-desktop');
    const tablet = screen.getByTestId('html-preview-viewport-tablet');
    const mobile = screen.getByTestId('html-preview-viewport-mobile');

    expect(screen.getByTestId('html-preview-viewport-stage')).toHaveAttribute(
      'data-compare',
      'true',
    );
    expect(desktop).toHaveAttribute('data-active', 'false');
    expect(tablet).toHaveAttribute('data-active', 'true');
    expect(mobile).toHaveAttribute('data-active', 'false');
    expect(within(tablet).getByTestId('html-preview-annotation-layer')).toBeInTheDocument();
    expect(desktop.querySelector('[data-testid="html-preview-annotation-layer"]')).toBeNull();
    expect(mobile.querySelector('[data-testid="html-preview-annotation-layer"]')).toBeNull();
  });

  test('does not cover the iframe in selector mode so the existing bridge picker remains native', async () => {
    expect(useCanvasStore.getState().enterVisualAnnotationMode({ markKind: 'selector' })).toBe(
      true,
    );

    render(<HtmlPreview filePath={annotationPath} />);

    await waitFor(() => {
      expect(screen.getByTestId('html-preview-iframe')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('html-preview-annotation-layer')).toBeNull();
    expect(useCanvasStore.getState().pickModeActive).toBe(true);
  });
});
