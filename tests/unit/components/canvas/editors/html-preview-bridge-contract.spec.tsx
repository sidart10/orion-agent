import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useCanvasStore, BUFFER_PREFIX, type TabState } from '@/stores/canvasStore';
import { resetApprovalsForTests, type OrionBridge } from '@/lib/canvas/bridge';

const { expose } = vi.hoisted(() => ({ expose: vi.fn() }));

// Capture the endpoint passed by the real renderer. Only the browser transport
// and desktop services are mocked; endpoint construction and policy stay real.
vi.mock('comlink', () => ({ expose }));
vi.mock('@tauri-apps/plugin-fs', () => ({ readTextFile: vi.fn() }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openPath: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ convertFileSrc: (path: string) => `asset://${path}` }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock('@/hooks/useProjectDir', () => ({ useProjectDir: () => null }));
vi.mock('@/lib/canvas/artifact-brand', () => ({ loadActiveArtifactBrand: async () => null }));
vi.mock('@/lib/path-service', () => ({
  isPathServiceReady: () => true,
  getOrionRoot: () => '/Users/test/Orion/vaults/bridge-contract',
}));

import HtmlPreview from '@/components/canvas/editors/HtmlPreview';

const filePath = `${BUFFER_PREFIX}bridge-contract`;

async function mountBridge(): Promise<OrionBridge> {
  render(<HtmlPreview filePath={filePath} />);
  fireEvent.load(await screen.findByTestId('html-preview-iframe'));
  expect(expose).toHaveBeenCalled();
  return expose.mock.calls.at(-1)![0] as OrionBridge;
}

beforeEach(() => {
  vi.clearAllMocks();
  resetApprovalsForTests();
  vi.stubGlobal('MessageChannel', class {
    port1 = { close: vi.fn() };
    port2 = { close: vi.fn() };
  });
  useCanvasStore.getState().reset();
  const tab: TabState = {
    id: 'bridge-tab',
    filePath,
    fileName: 'Bridge contract',
    extension: 'html',
    mode: 'htmlpreview',
    isDirty: false,
    htmlContent: '<main><h1>Bridge contract</h1></main>',
  };
  useCanvasStore.setState({
    isCanvasOpen: true,
    mode: 'htmlpreview',
    openTabs: [tab],
    activeTabId: tab.id,
    activeFile: { filePath, fileName: tab.fileName, extension: tab.extension },
    conversationId: 'bridge-contract-session',
  });
});

afterEach(() => {
  cleanup();
  resetApprovalsForTests();
  vi.unstubAllGlobals();
});

describe('HtmlPreview bridge availability documented in canvas-bridge/SKILL.md', () => {
  it('resolves media URLs but has no directory listing or filesystem reader', async () => {
    const bridge = await mountBridge();
    expect(await bridge.resolveMedia({ path: 'Resources/image.png' })).toMatchObject({ ok: true });
    expect(await bridge.vault.list({ category: 'all' })).toEqual({ ok: true, items: [] });
    expect(await bridge.vault.readMedia({ path: 'Resources/image.png' })).toMatchObject({
      ok: false, error: { code: 'internal' },
    });
  });

  it('loads scoped state and subscribes, but refuses state saves and emitted events', async () => {
    const bridge = await mountBridge();
    expect(await bridge.state.load({ key: 'draft' })).toEqual({ ok: true, found: false });
    expect(await bridge.events.on({ name: 'submit' }, vi.fn())).toMatchObject({ ok: true });
    await expect(bridge.state.save({ key: 'draft', value: 1 })).rejects.toThrow('permission denied');
    await expect(bridge.events.emit({ name: 'submit', payload: 1 })).rejects.toThrow('permission denied');
    expect(await bridge.state.load({ key: 'draft' })).toEqual({ ok: true, found: false });
  });

  it('keeps tools and write proposals unavailable even with an active session and tab', async () => {
    const bridge = await mountBridge();
    for (const result of [
      await bridge.tools.invoke({ name: 'example' }),
      await bridge.vault.proposeWrite({ path: 'Resources/draft.md', contents: 'draft' }),
    ]) {
      expect(result).toMatchObject({ ok: false, error: { code: 'notImplemented' } });
    }
    expect(useCanvasStore.getState().pendingWrites).toEqual([]);
  });

  it.each(['conversationId', 'activeTabId'] as const)(
    'keeps state, events and selection unavailable without %s',
    async (coordinate) => {
      useCanvasStore.setState({ [coordinate]: null });
      if (coordinate === 'activeTabId') {
        // With no active artifact, HtmlPreview uses the normal file-read path.
        const { readTextFile } = await import('@tauri-apps/plugin-fs');
        vi.mocked(readTextFile).mockResolvedValue('<h1>No active tab</h1>');
      }
      const bridge = await mountBridge();
      for (const result of [
        await bridge.state.load({ key: 'draft' }),
        await bridge.state.save({ key: 'draft', value: 1 }),
        await bridge.events.on({ name: 'submit' }, vi.fn()),
        await bridge.events.emit({ name: 'submit' }),
        await bridge.selection.select({ selector: 'h1' }),
      ]) {
        expect(result).toMatchObject({ ok: false, error: { code: 'notImplemented' } });
      }
    },
  );

  it('refuses a first selection until the user starts picking an HTML element', async () => {
    const bridge = await mountBridge();
    await expect(bridge.selection.select({ selector: 'h1' })).rejects.toThrow('permission denied');
    expect(useCanvasStore.getState().lastSelection).toBeNull();
    act(() => {
      expect(useCanvasStore.getState().enterVisualAnnotationMode({ markKind: 'selector' })).toBe(true);
    });
    await act(async () => {
      expect(await bridge.selection.select({ selector: 'h1' })).toEqual({ ok: true, accepted: true });
    });
    expect(useCanvasStore.getState().lastSelection?.selector).toBe('h1');
  });
});
