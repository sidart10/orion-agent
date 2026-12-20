import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { useCanvasStore, BUFFER_PREFIX, isBufferPath } from '@/stores/canvasStore'

/**
 * Controllable requestAnimationFrame mock (IMPL-034).
 *
 * The store throttles `updateStreamingHtml` through requestAnimationFrame so
 * rapid input_json_delta partials coalesce into ONE React commit per frame.
 * jsdom's rAF is async (macrotask), which would make synchronous assertions
 * racy. We stub rAF/cAF with a manual frame queue so a test can:
 *   - schedule rapid updates,
 *   - assert they coalesced (only the queue depth matters),
 *   - then `flushFrame()` to run pending callbacks deterministically.
 */
function installRafMock() {
  const callbacks = new Map<number, FrameRequestCallback>()
  let nextId = 1

  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback): number => {
    const id = nextId++
    callbacks.set(id, cb)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number): void => {
    callbacks.delete(id)
  })

  return {
    /** Number of pending rAF callbacks (proves coalescing → expect 1). */
    pending: () => callbacks.size,
    /** Run all pending callbacks once (one animation frame). */
    flushFrame: () => {
      const pending = Array.from(callbacks.entries())
      callbacks.clear()
      for (const [, cb] of pending) cb(performance.now())
    },
    restore: () => {
      callbacks.clear()
      vi.unstubAllGlobals()
    },
  }
}

/** Read the active tab's per-tab htmlContent (IMPL-007 moved this off the root). */
function activeHtml(): string | null {
  const s = useCanvasStore.getState()
  return s.openTabs.find((t) => t.id === s.activeTabId)?.htmlContent ?? null
}

describe('canvasStore -- HTML artifact mode', () => {
  beforeEach(() => {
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
      isCanvasFullscreen: false,
      workbookData: null,
    })
  })

  describe('htmlContent per-tab state (IMPL-007)', () => {
    it('no active tab → active html is null', () => {
      expect(activeHtml()).toBeNull()
    })

    it('setHtmlContent writes to the active tab', () => {
      useCanvasStore.getState().openHtmlArtifact('<p>initial</p>')
      useCanvasStore.getState().setHtmlContent('<h1>Hello</h1>')
      expect(activeHtml()).toBe('<h1>Hello</h1>')
    })

    it('setHtmlContent clears the active tab with null', () => {
      useCanvasStore.getState().openHtmlArtifact('<p>test</p>')
      useCanvasStore.getState().setHtmlContent(null)
      expect(activeHtml()).toBeNull()
    })

    it('setHtmlContent is a no-op when there is no active tab', () => {
      // No tab open — must not throw and must not create state
      useCanvasStore.getState().setHtmlContent('<p>orphan</p>')
      const state = useCanvasStore.getState()
      expect(state.openTabs).toHaveLength(0)
      expect(activeHtml()).toBeNull()
    })
  })

  describe('openHtmlArtifact', () => {
    it('opens canvas in htmlpreview mode with HTML content', () => {
      useCanvasStore.getState().openHtmlArtifact('<div>artifact</div>', 'My Artifact')

      const state = useCanvasStore.getState()
      expect(state.isCanvasOpen).toBe(true)
      expect(state.mode).toBe('htmlpreview')
      expect(activeHtml()).toBe('<div>artifact</div>')
    })

    it('creates a tab and makes it active', () => {
      useCanvasStore.getState().openHtmlArtifact('<p>tabbed</p>', 'Tabbed')

      const state = useCanvasStore.getState()
      expect(state.openTabs).toHaveLength(1)
      expect(state.activeTabId).toBe(state.openTabs[0].id)
      expect(state.openTabs[0].mode).toBe('htmlpreview')
      expect(state.openTabs[0].htmlContent).toBe('<p>tabbed</p>')
    })

    it('sets activeFile with BUFFER_PREFIX path', () => {
      useCanvasStore.getState().openHtmlArtifact('<p>test</p>', 'Test')

      const state = useCanvasStore.getState()
      expect(state.activeFile).not.toBeNull()
      expect(isBufferPath(state.activeFile!.filePath)).toBe(true)
      expect(state.activeFile!.filePath).toContain('html-artifact')
    })

    it('uses default title when none provided', () => {
      useCanvasStore.getState().openHtmlArtifact('<p>test</p>')

      const state = useCanvasStore.getState()
      expect(state.activeFile!.fileName).toBe('HTML Artifact')
    })

    it('uses custom title when provided', () => {
      useCanvasStore.getState().openHtmlArtifact('<p>test</p>', 'My Dashboard')

      const state = useCanvasStore.getState()
      expect(state.activeFile!.fileName).toBe('My Dashboard')
    })

    it('sets extension to html', () => {
      useCanvasStore.getState().openHtmlArtifact('<p>test</p>')

      const state = useCanvasStore.getState()
      expect(state.activeFile!.extension).toBe('html')
    })

    it('clears editor and pending state', () => {
      useCanvasStore.getState().openHtmlArtifact('<p>test</p>')

      const state = useCanvasStore.getState()
      expect(state.isDirty).toBe(false)
      expect(state.lastSaved).toBeNull()
      expect(state.editorContent).toBeNull()
      expect(state.pendingSetContent).toBeNull()
    })
  })

  // ── IMPL-007: per-tab HTML isolation ──────────────────────────────
  describe('per-tab HTML isolation (IMPL-007)', () => {
    it('open html in tab1, then tab2 → both tabs keep their own content', () => {
      const store = useCanvasStore.getState()
      store.openHtmlArtifact('<h1>Artifact A</h1>', 'A')
      const tab1Id = useCanvasStore.getState().activeTabId

      store.openHtmlArtifact('<h1>Artifact B</h1>', 'B')
      const tab2Id = useCanvasStore.getState().activeTabId

      const state = useCanvasStore.getState()
      expect(tab1Id).not.toBe(tab2Id)
      expect(state.openTabs).toHaveLength(2)

      const tab1 = state.openTabs.find((t) => t.id === tab1Id)
      const tab2 = state.openTabs.find((t) => t.id === tab2Id)
      expect(tab1!.htmlContent).toBe('<h1>Artifact A</h1>')
      expect(tab2!.htmlContent).toBe('<h1>Artifact B</h1>')
    })

    it('opening a 2nd artifact does NOT wipe the 1st (the core bug)', () => {
      const store = useCanvasStore.getState()
      store.openHtmlArtifact('<h1>First</h1>', 'First')
      const tab1Id = useCanvasStore.getState().activeTabId

      // Opening a 2nd artifact used to overwrite the single global htmlContent.
      store.openHtmlArtifact('<h1>Second</h1>', 'Second')

      const tab1 = useCanvasStore
        .getState()
        .openTabs.find((t) => t.id === tab1Id)
      expect(tab1!.htmlContent).toBe('<h1>First</h1>')
    })

    it('switch back to tab1 → content preserved and surfaced as active', () => {
      const store = useCanvasStore.getState()
      store.openHtmlArtifact('<h1>Artifact A</h1>', 'A')
      const tab1Id = useCanvasStore.getState().activeTabId!

      store.openHtmlArtifact('<h1>Artifact B</h1>', 'B')
      expect(activeHtml()).toBe('<h1>Artifact B</h1>')

      // Switch back to tab1
      store.switchTab(tab1Id)
      expect(useCanvasStore.getState().activeTabId).toBe(tab1Id)
      expect(activeHtml()).toBe('<h1>Artifact A</h1>')
    })

    it('close tab1 → tab2 unaffected', () => {
      const store = useCanvasStore.getState()
      store.openHtmlArtifact('<h1>Artifact A</h1>', 'A')
      const tab1Id = useCanvasStore.getState().activeTabId!

      store.openHtmlArtifact('<h1>Artifact B</h1>', 'B')
      const tab2Id = useCanvasStore.getState().activeTabId!

      store.removeTab(tab1Id)

      const state = useCanvasStore.getState()
      expect(state.openTabs).toHaveLength(1)
      expect(state.openTabs[0].id).toBe(tab2Id)
      expect(state.openTabs[0].htmlContent).toBe('<h1>Artifact B</h1>')
    })

    it('removeTab cleans up that tab\'s html (no orphaned content)', () => {
      const store = useCanvasStore.getState()
      store.openHtmlArtifact('<h1>Only</h1>', 'Only')
      const tabId = useCanvasStore.getState().activeTabId!

      store.removeTab(tabId)

      const state = useCanvasStore.getState()
      expect(state.openTabs).toHaveLength(0)
      expect(activeHtml()).toBeNull()
    })

    it('setHtmlContent on tab2 does not bleed into tab1', () => {
      const store = useCanvasStore.getState()
      store.openHtmlArtifact('<h1>A</h1>', 'A')
      const tab1Id = useCanvasStore.getState().activeTabId!

      store.openHtmlArtifact('<h1>B</h1>', 'B')
      // Mutate the active (2nd) tab via setHtmlContent
      store.setHtmlContent('<h1>B-edited</h1>')

      const state = useCanvasStore.getState()
      expect(state.openTabs.find((t) => t.id === tab1Id)!.htmlContent).toBe(
        '<h1>A</h1>',
      )
      expect(activeHtml()).toBe('<h1>B-edited</h1>')
    })

    it('file-mode tabs default htmlContent to null', () => {
      // openFile creates a non-HTML tab; htmlContent must initialize to null
      useCanvasStore.getState().openFile('/abs/Projects/notes.md', 'document')
      const state = useCanvasStore.getState()
      const tab = state.openTabs.find((t) => t.id === state.activeTabId)
      expect(tab).toBeDefined()
      expect(tab!.htmlContent).toBeNull()
    })
  })

  describe('reset clears per-tab htmlContent', () => {
    it('reset clears all tabs (and their html)', () => {
      useCanvasStore.getState().openHtmlArtifact('<p>some content</p>')
      useCanvasStore.getState().reset()
      const state = useCanvasStore.getState()
      expect(state.openTabs).toHaveLength(0)
      expect(activeHtml()).toBeNull()
    })
  })

  // ── IMPL-013: per-tab HTML streaming (Phase P5) ───────────────────
  // NOTE: IMPL-034 made updateStreamingHtml rAF-throttled, so these tests now
  // install the rAF mock and flushFrame() after scheduling partials.
  describe('HTML streaming per-tab (IMPL-013)', () => {
    let raf: ReturnType<typeof installRafMock>

    beforeEach(() => {
      raf = installRafMock()
    })
    afterEach(() => {
      raf.restore()
    })

    /** Open a fresh HTML artifact tab and return its id. */
    function openArtifact(html = '<p>seed</p>', title = 'Artifact'): string {
      useCanvasStore.getState().openHtmlArtifact(html, title)
      const id = useCanvasStore.getState().activeTabId
      if (!id) throw new Error('expected an active tab after openHtmlArtifact')
      return id
    }

    it('new HTML artifact tabs default to not-streaming', () => {
      openArtifact()
      const tab = useCanvasStore.getState().openTabs[0]
      expect(tab.htmlStreaming).toBe(false)
      expect(tab.htmlStreamingContent).toBeNull()
    })

    it('updateStreamingHtml sets the streaming flag + content on the tagged tab', () => {
      // R1: updateStreamingHtml routes by toolId, so tag the tab first.
      useCanvasStore.getState().beginHtmlStream('tool-1', 'A')
      useCanvasStore.getState().updateStreamingHtml('tool-1', '<h1>partial</h1>')
      raf.flushFrame()
      const tab = useCanvasStore.getState().openTabs[0]
      expect(tab.htmlStreaming).toBe(true)
      expect(tab.htmlStreamingContent).toBe('<h1>partial</h1>')
    })

    it('multiple updateStreamingHtml calls accumulate (latest content wins)', () => {
      useCanvasStore.getState().beginHtmlStream('tool-1', 'A')
      const { updateStreamingHtml } = useCanvasStore.getState()
      updateStreamingHtml('tool-1', '<h1>a</h1>')
      updateStreamingHtml('tool-1', '<h1>ab</h1>')
      updateStreamingHtml('tool-1', '<h1>abc</h1>')
      raf.flushFrame()
      const tab = useCanvasStore.getState().openTabs[0]
      expect(tab.htmlStreaming).toBe(true)
      expect(tab.htmlStreamingContent).toBe('<h1>abc</h1>')
    })

    it('finalizeStreamingHtml commits to htmlContent + clears streaming state', () => {
      useCanvasStore.getState().beginHtmlStream('tool-1', 'A')
      useCanvasStore.getState().updateStreamingHtml('tool-1', '<p>streaming</p>')
      raf.flushFrame()
      useCanvasStore.getState().finalizeStreamingHtml('<p>final</p>')
      const tab = useCanvasStore.getState().openTabs[0]
      expect(tab.htmlContent).toBe('<p>final</p>')
      expect(tab.htmlStreaming).toBe(false)
      expect(tab.htmlStreamingContent).toBeNull()
    })

    it('streaming on the tagged tab does not affect other open tabs', () => {
      const tab1Id = openArtifact('<p>tab1</p>', 'Tab 1')
      // Tag the second tab as the streaming target (tool-2).
      useCanvasStore.getState().beginHtmlStream('tool-2', 'Tab 2')
      const tab2Id = useCanvasStore.getState().activeTabId!
      expect(tab1Id).not.toBe(tab2Id)

      useCanvasStore.getState().updateStreamingHtml('tool-2', '<p>tab2 streaming</p>')
      raf.flushFrame()

      const state = useCanvasStore.getState()
      const tab1 = state.openTabs.find((t) => t.id === tab1Id)!
      const tab2 = state.openTabs.find((t) => t.id === tab2Id)!

      // Tagged tab (tab2) streams
      expect(tab2.htmlStreaming).toBe(true)
      expect(tab2.htmlStreamingContent).toBe('<p>tab2 streaming</p>')
      // Untagged tab (tab1) is untouched
      expect(tab1.htmlStreaming).toBe(false)
      expect(tab1.htmlStreamingContent).toBeNull()
      expect(tab1.htmlContent).toBe('<p>tab1</p>')
    })

    it('updateStreamingHtml is a no-op when no tab carries the toolId', () => {
      // beforeEach clears tabs → activeTabId is null
      expect(useCanvasStore.getState().activeTabId).toBeNull()
      useCanvasStore.getState().updateStreamingHtml('tool-x', '<p>ignored</p>')
      raf.flushFrame()
      expect(useCanvasStore.getState().openTabs).toEqual([])
    })

    it('finalizeStreamingHtml is a no-op when there is no active tab', () => {
      expect(useCanvasStore.getState().activeTabId).toBeNull()
      useCanvasStore.getState().finalizeStreamingHtml('<p>ignored</p>')
      expect(useCanvasStore.getState().openTabs).toEqual([])
    })
  })

  // ── IMPL-034: HTML streaming wiring (begin/throttle/finalize-for-tool) ──
  describe('HTML streaming wiring (IMPL-034)', () => {
    let raf: ReturnType<typeof installRafMock>

    beforeEach(() => {
      raf = installRafMock()
    })
    afterEach(() => {
      raf.restore()
    })

    it('beginHtmlStream opens an empty htmlpreview tab tagged with the toolId', () => {
      useCanvasStore.getState().beginHtmlStream('tool-1', 'Live Dashboard')

      const state = useCanvasStore.getState()
      expect(state.isCanvasOpen).toBe(true)
      expect(state.mode).toBe('htmlpreview')
      expect(state.openTabs).toHaveLength(1)

      const tab = state.openTabs[0]
      expect(state.activeTabId).toBe(tab.id)
      expect(tab.streamingToolId).toBe('tool-1')
      expect(tab.htmlStreaming).toBe(true)
      expect(tab.htmlContent).toBeNull()
      expect(tab.htmlStreamingContent).toBeNull()
      expect(tab.fileName).toBe('Live Dashboard')
      expect(isBufferPath(tab.filePath)).toBe(true)
      // It must NOT have created a duplicate via the atomic path.
      expect(state.activeFile!.extension).toBe('html')
    })

    it('beginHtmlStream is idempotent — re-arming the same toolId reuses the tab', () => {
      useCanvasStore.getState().beginHtmlStream('tool-1', 'First')
      const firstId = useCanvasStore.getState().activeTabId

      useCanvasStore.getState().beginHtmlStream('tool-1', 'Second')

      const state = useCanvasStore.getState()
      expect(state.openTabs).toHaveLength(1)
      expect(state.activeTabId).toBe(firstId)
      expect(state.openTabs[0].streamingToolId).toBe('tool-1')
    })

    it('updateStreamingHtml coalesces rapid calls into ONE rAF commit', () => {
      useCanvasStore.getState().beginHtmlStream('tool-1')
      const { updateStreamingHtml } = useCanvasStore.getState()

      updateStreamingHtml('tool-1', '<h1>a')
      updateStreamingHtml('tool-1', '<h1>ab')
      updateStreamingHtml('tool-1', '<h1>abc')

      // All three coalesced into a single pending frame; nothing committed yet.
      expect(raf.pending()).toBe(1)
      const beforeFlush = useCanvasStore
        .getState()
        .openTabs.find((t) => t.streamingToolId === 'tool-1')!
      expect(beforeFlush.htmlStreamingContent).toBeNull()

      raf.flushFrame()

      const afterFlush = useCanvasStore
        .getState()
        .openTabs.find((t) => t.streamingToolId === 'tool-1')!
      expect(afterFlush.htmlStreaming).toBe(true)
      // Latest partial wins; the intermediate ones never produced a commit.
      expect(afterFlush.htmlStreamingContent).toBe('<h1>abc')
    })

    it('updateStreamingHtml writes the STREAMING tab even when another tab is active', () => {
      // tab1 is the streaming target...
      useCanvasStore.getState().beginHtmlStream('tool-1', 'Streaming')
      const streamTabId = useCanvasStore.getState().activeTabId!
      // ...then the user opens an unrelated artifact (now the active tab).
      useCanvasStore.getState().openHtmlArtifact('<p>other</p>', 'Other')
      const otherTabId = useCanvasStore.getState().activeTabId!
      expect(streamTabId).not.toBe(otherTabId)

      useCanvasStore.getState().updateStreamingHtml('tool-1', '<p>partial</p>')
      raf.flushFrame()

      const state = useCanvasStore.getState()
      const streamTab = state.openTabs.find((t) => t.id === streamTabId)!
      const otherTab = state.openTabs.find((t) => t.id === otherTabId)!
      // The stream lands on the tagged tab, not the (different) active tab.
      expect(streamTab.htmlStreamingContent).toBe('<p>partial</p>')
      expect(streamTab.htmlStreaming).toBe(true)
      // The active-but-unrelated tab is untouched.
      expect(otherTab.htmlStreamingContent).toBeNull()
      expect(otherTab.htmlStreaming).toBe(false)
      expect(otherTab.htmlContent).toBe('<p>other</p>')
    })

    it('finalizeStreamingHtmlForTool commits to the tagged tab + clears (drain no-ops on it)', () => {
      useCanvasStore.getState().beginHtmlStream('tool-1', 'Dashboard')
      const streamTabId = useCanvasStore.getState().activeTabId!

      // Schedule a partial (a pending rAF exists) then finalize before it fires.
      useCanvasStore.getState().updateStreamingHtml('tool-1', '<p>mid-stream</p>')
      expect(raf.pending()).toBe(1)

      useCanvasStore
        .getState()
        .finalizeStreamingHtmlForTool('tool-1', '<p>FINAL</p>')

      // R1: finalize does NOT cancel the shared rAF (other tools may have pending
      // writes) — it only deletes THIS tool's pending write. The frame is still
      // queued but will no-op for this tab (its streamingToolId is now null).
      expect(raf.pending()).toBe(1)

      const tab = useCanvasStore
        .getState()
        .openTabs.find((t) => t.id === streamTabId)!
      expect(tab.htmlContent).toBe('<p>FINAL</p>')
      expect(tab.htmlStreaming).toBe(false)
      expect(tab.htmlStreamingContent).toBeNull()
      expect(tab.streamingToolId).toBeNull()

      // Flushing afterward must NOT resurrect the finalized partial — the
      // tool's pending write was dropped + the tab is no longer tagged.
      raf.flushFrame()
      const after = useCanvasStore
        .getState()
        .openTabs.find((t) => t.id === streamTabId)!
      expect(after.htmlContent).toBe('<p>FINAL</p>')
      expect(after.htmlStreamingContent).toBeNull()
    })

    it('two concurrent tools finalize independently — finalizing A leaves B\'s pending write intact', () => {
      // R1: per-toolId routing means finalizing tool-A must not cancel tool-B's
      // pending rAF write. Both share ONE rAF; the drain handles each by toolId.
      useCanvasStore.getState().beginHtmlStream('tool-A', 'A')
      const tabAId = useCanvasStore.getState().activeTabId!
      useCanvasStore.getState().beginHtmlStream('tool-B', 'B')
      const tabBId = useCanvasStore.getState().activeTabId!

      useCanvasStore.getState().updateStreamingHtml('tool-A', '<p>A-partial</p>')
      useCanvasStore.getState().updateStreamingHtml('tool-B', '<p>B-partial</p>')
      // Both coalesced into ONE shared frame.
      expect(raf.pending()).toBe(1)

      // Finalize A before the frame fires — drops only A's pending write.
      useCanvasStore
        .getState()
        .finalizeStreamingHtmlForTool('tool-A', '<p>A-FINAL</p>')

      raf.flushFrame()

      const state = useCanvasStore.getState()
      const tabA = state.openTabs.find((t) => t.id === tabAId)!
      const tabB = state.openTabs.find((t) => t.id === tabBId)!
      // A committed its authoritative final, NOT the dropped partial.
      expect(tabA.htmlContent).toBe('<p>A-FINAL</p>')
      expect(tabA.htmlStreaming).toBe(false)
      expect(tabA.streamingToolId).toBeNull()
      // B's pending partial still landed on the drained frame (not cancelled).
      expect(tabB.htmlStreamingContent).toBe('<p>B-partial</p>')
      expect(tabB.htmlStreaming).toBe(true)
      expect(tabB.streamingToolId).toBe('tool-B')
    })

    it('finalizeStreamingHtmlForTool lands on the SAME tab (no duplicate)', () => {
      useCanvasStore.getState().beginHtmlStream('tool-1', 'Solo')
      expect(useCanvasStore.getState().openTabs).toHaveLength(1)

      useCanvasStore
        .getState()
        .finalizeStreamingHtmlForTool('tool-1', '<p>done</p>')

      // Still exactly one tab — finalize mutated, it did not create.
      expect(useCanvasStore.getState().openTabs).toHaveLength(1)
      expect(useCanvasStore.getState().openTabs[0].htmlContent).toBe(
        '<p>done</p>',
      )
    })

    it('streaming on tool-1 does not disturb a sibling tab opened by tool-2', () => {
      useCanvasStore.getState().beginHtmlStream('tool-1', 'A')
      const tab1Id = useCanvasStore.getState().activeTabId!
      // Open a second streaming tab; clear its tag so tool-1 stays the only
      // streaming target for updateStreamingHtml's finder.
      useCanvasStore.getState().openHtmlArtifact('<h1>B-final</h1>', 'B')
      const tab2Id = useCanvasStore.getState().activeTabId!
      expect(tab1Id).not.toBe(tab2Id)

      useCanvasStore.getState().updateStreamingHtml('tool-1', '<h1>A-partial</h1>')
      raf.flushFrame()

      const state = useCanvasStore.getState()
      const tab1 = state.openTabs.find((t) => t.id === tab1Id)!
      const tab2 = state.openTabs.find((t) => t.id === tab2Id)!
      expect(tab1.htmlStreamingContent).toBe('<h1>A-partial</h1>')
      expect(tab1.htmlStreaming).toBe(true)
      // tab2 (the unrelated artifact) keeps its own committed content.
      expect(tab2.htmlContent).toBe('<h1>B-final</h1>')
      expect(tab2.htmlStreaming).toBe(false)
      expect(tab2.htmlStreamingContent).toBeNull()
    })

    it('updateStreamingHtml no-ops (commits nothing) when no tab carries the toolId', () => {
      expect(useCanvasStore.getState().activeTabId).toBeNull()
      useCanvasStore.getState().updateStreamingHtml('tool-x', '<p>ignored</p>')
      // A frame is scheduled, but flushing finds no target and writes nothing.
      raf.flushFrame()
      expect(useCanvasStore.getState().openTabs).toEqual([])
    })

    it('finalizeStreamingHtmlForTool is a no-op for an unknown toolId', () => {
      useCanvasStore.getState().beginHtmlStream('tool-1', 'A')
      const before = useCanvasStore.getState().openTabs[0]

      useCanvasStore
        .getState()
        .finalizeStreamingHtmlForTool('tool-UNKNOWN', '<p>nope</p>')

      const after = useCanvasStore.getState().openTabs[0]
      // The real streaming tab is untouched.
      expect(after.htmlContent).toBeNull()
      expect(after.streamingToolId).toBe('tool-1')
      expect(after.htmlStreaming).toBe(before.htmlStreaming)
    })

    it('reset cancels a pending HTML rAF (no leak / late write)', () => {
      useCanvasStore.getState().beginHtmlStream('tool-1', 'A')
      useCanvasStore.getState().updateStreamingHtml('tool-1', '<p>mid</p>')
      expect(raf.pending()).toBe(1)

      useCanvasStore.getState().reset()

      // reset must have cancelled the pending frame.
      expect(raf.pending()).toBe(0)
      expect(useCanvasStore.getState().openTabs).toEqual([])

      // A late flush must not resurrect anything.
      raf.flushFrame()
      expect(useCanvasStore.getState().openTabs).toEqual([])
    })
  })

  // ── R1 (CODE_REVIEW): per-toolId routing — no cross-contamination ──────────
  describe('per-toolId streaming routing (R1)', () => {
    let raf: ReturnType<typeof installRafMock>

    beforeEach(() => {
      raf = installRafMock()
    })
    afterEach(() => {
      raf.restore()
    })

    it('two concurrent toolIds write their OWN tab (no cross-contamination)', () => {
      // Two concurrent canvas-html tool calls in one turn.
      useCanvasStore.getState().beginHtmlStream('tool-A', 'A')
      const tabAId = useCanvasStore.getState().activeTabId!
      useCanvasStore.getState().beginHtmlStream('tool-B', 'B')
      const tabBId = useCanvasStore.getState().activeTabId!
      expect(tabAId).not.toBe(tabBId)

      // Interleaved partials, each tagged by its own toolId.
      useCanvasStore.getState().updateStreamingHtml('tool-A', 'aaa')
      useCanvasStore.getState().updateStreamingHtml('tool-B', 'bbb')
      // Both coalesced into ONE shared rAF.
      expect(raf.pending()).toBe(1)
      raf.flushFrame()

      const state = useCanvasStore.getState()
      const tabA = state.openTabs.find((t) => t.id === tabAId)!
      const tabB = state.openTabs.find((t) => t.id === tabBId)!
      // A got 'aaa', B got 'bbb' — never swapped (the FIRST-streaming-tab bug).
      expect(tabA.htmlStreamingContent).toBe('aaa')
      expect(tabB.htmlStreamingContent).toBe('bbb')
      expect(tabA.streamingToolId).toBe('tool-A')
      expect(tabB.streamingToolId).toBe('tool-B')
    })
  })

  // ── R2 (CODE_REVIEW): abortStreamingHtml clears stuck streaming flags ──────
  describe('abortStreamingHtml (R2)', () => {
    let raf: ReturnType<typeof installRafMock>

    beforeEach(() => {
      raf = installRafMock()
    })
    afterEach(() => {
      raf.restore()
    })

    it('abortStreamingHtml(toolId) keeps the partial as htmlContent + clears flags', () => {
      useCanvasStore.getState().beginHtmlStream('tool-1', 'A')
      const tabId = useCanvasStore.getState().activeTabId!
      useCanvasStore.getState().updateStreamingHtml('tool-1', '<p>partial</p>')
      raf.flushFrame()
      // Sanity: the tab is mid-stream.
      expect(
        useCanvasStore.getState().openTabs.find((t) => t.id === tabId)!.htmlStreaming,
      ).toBe(true)

      useCanvasStore.getState().abortStreamingHtml('tool-1')

      const tab = useCanvasStore.getState().openTabs.find((t) => t.id === tabId)!
      // Best-effort: the partial is committed as the tab's content.
      expect(tab.htmlContent).toBe('<p>partial</p>')
      expect(tab.htmlStreaming).toBe(false)
      expect(tab.htmlStreamingContent).toBeNull()
      expect(tab.streamingToolId).toBeNull()
    })

    it('abortStreamingHtml() (no arg) clears ALL streaming tabs', () => {
      useCanvasStore.getState().beginHtmlStream('tool-A', 'A')
      const tabAId = useCanvasStore.getState().activeTabId!
      useCanvasStore.getState().beginHtmlStream('tool-B', 'B')
      const tabBId = useCanvasStore.getState().activeTabId!
      useCanvasStore.getState().updateStreamingHtml('tool-A', 'aaa')
      useCanvasStore.getState().updateStreamingHtml('tool-B', 'bbb')
      raf.flushFrame()

      // Wholesale abort — every streaming tab is cleared at once.
      useCanvasStore.getState().abortStreamingHtml()

      const state = useCanvasStore.getState()
      const tabA = state.openTabs.find((t) => t.id === tabAId)!
      const tabB = state.openTabs.find((t) => t.id === tabBId)!
      for (const tab of [tabA, tabB]) {
        expect(tab.htmlStreaming).toBe(false)
        expect(tab.htmlStreamingContent).toBeNull()
        expect(tab.streamingToolId).toBeNull()
      }
      expect(tabA.htmlContent).toBe('aaa')
      expect(tabB.htmlContent).toBe('bbb')
    })

    it('abortStreamingHtml cancels a pending rAF + drops the pending write', () => {
      useCanvasStore.getState().beginHtmlStream('tool-1', 'A')
      const tabId = useCanvasStore.getState().activeTabId!
      // Schedule a partial (rAF pending) then abort before it fires.
      useCanvasStore.getState().updateStreamingHtml('tool-1', '<p>mid</p>')
      expect(raf.pending()).toBe(1)

      useCanvasStore.getState().abortStreamingHtml('tool-1')
      // The shared rAF was cancelled.
      expect(raf.pending()).toBe(0)

      const tab = useCanvasStore.getState().openTabs.find((t) => t.id === tabId)!
      // No partial had committed (rAF never flushed) → htmlContent stays null.
      expect(tab.htmlContent).toBeNull()
      expect(tab.htmlStreaming).toBe(false)
      expect(tab.streamingToolId).toBeNull()

      // A late flush must not resurrect the dropped write.
      raf.flushFrame()
      const after = useCanvasStore.getState().openTabs.find((t) => t.id === tabId)!
      expect(after.htmlStreaming).toBe(false)
      expect(after.htmlStreamingContent).toBeNull()
    })

    it('abortStreamingHtml is a no-op when no streaming tab matches', () => {
      useCanvasStore.getState().openHtmlArtifact('<p>plain</p>', 'Plain')
      const before = useCanvasStore.getState().openTabs[0]
      // No streaming tab tagged with this id → no-op.
      useCanvasStore.getState().abortStreamingHtml('tool-nope')
      const after = useCanvasStore.getState().openTabs[0]
      expect(after).toEqual(before)
    })
  })
})
