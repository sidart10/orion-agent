/**
 * Canvas Store — Diff/Approval seam (Track C3, 2026-06-01)
 *
 * Covers the three AI-WITH-YOU write-proposal actions on the GLOBAL pendingWrites
 * queue:
 *   - enqueueWriteProposal: stages a `pending` proposal, captures provenance
 *     (conversationId), and NEVER writes; auto-opens the canvas `diff` tool-panel.
 *   - applyProposal (Approve): the ONLY write path — calls writeCanvasFile once,
 *     then removes the proposal.
 *   - discardProposal (Reject): removes the proposal with NO write.
 *   - requestChangesProposal (Request changes): transitions to
 *     `changes-requested` WITHOUT writing and WITHOUT discarding; records feedback.
 *   - editProposal returns a `changes-requested` proposal to `pending`.
 *
 * Verifies VAL-C3-1.
 */

import { describe, test, expect, beforeEach, vi } from 'vitest'

// The ONLY write path the store uses is writeCanvasFile (applyProposal).
const mockWriteCanvasFile = vi.fn(async () => undefined)
const mockReadCanvasFile = vi.fn(async () => ({
  content: '',
  format: 'text' as const,
}))

vi.mock('@/lib/canvas/file-io', () => ({
  writeCanvasFile: (...args: unknown[]) => mockWriteCanvasFile(...(args as [])),
  readCanvasFile: (...args: unknown[]) => mockReadCanvasFile(...(args as [])),
}))

vi.mock('@/lib/path-service', () => ({
  isPathServiceReady: vi.fn(() => true),
  resolveVaultPath: (p: string) => `/Users/test/Orion/vaults/uid123/${p}`,
}))

import { useCanvasStore } from '@/stores/canvasStore'

function resetStore() {
  useCanvasStore.getState().reset()
}

beforeEach(() => {
  vi.clearAllMocks()
  resetStore()
})

describe('canvasStore Diff/Approval seam (Track C3)', () => {
  // ── enqueue: staging + provenance + never-writes ─────────────────────

  test('C3-UNIT-001: enqueueWriteProposal stages a pending proposal and never writes', () => {
    const id = useCanvasStore.getState().enqueueWriteProposal({
      path: 'Resources/notes/recipe.html',
      contents: '<h1>Recipe</h1>',
      summary: 'Save the recipe',
    })

    const proposals = useCanvasStore.getState().pendingWrites
    expect(proposals).toHaveLength(1)
    expect(proposals[0].proposalId).toBe(id)
    expect(proposals[0].status).toBe('pending')
    expect(proposals[0].path).toBe('Resources/notes/recipe.html')
    // Staging NEVER writes (silent-capture-or-edit).
    expect(mockWriteCanvasFile).toHaveBeenCalledTimes(0)
  })

  test('C3-UNIT-002: enqueue captures provenance (active conversationId)', () => {
    useCanvasStore.getState().setConversationId('conv-abc')
    useCanvasStore.getState().enqueueWriteProposal({
      path: 'Inbox/x.md',
      contents: 'body',
    })
    expect(useCanvasStore.getState().pendingWrites[0].conversationId).toBe(
      'conv-abc',
    )
  })

  test('C3-UNIT-003: enqueue auto-opens the diff tool-panel (discoverability)', () => {
    useCanvasStore.getState().enqueueWriteProposal({
      path: 'Inbox/y.md',
      contents: 'body',
    })
    const state = useCanvasStore.getState()
    const diffTab = state.openTabs.find((t) => t.toolPanelType === 'diff')
    expect(diffTab).toBeDefined()
    expect(state.activeTabId).toBe(diffTab?.id)
    expect(state.isCanvasOpen).toBe(true)
  })

  test('C3-UNIT-004: a second enqueue does NOT duplicate the diff tab (dedup)', () => {
    useCanvasStore.getState().enqueueWriteProposal({ path: 'a.md', contents: '1' })
    useCanvasStore.getState().enqueueWriteProposal({ path: 'b.md', contents: '2' })
    const diffTabs = useCanvasStore
      .getState()
      .openTabs.filter((t) => t.toolPanelType === 'diff')
    expect(diffTabs).toHaveLength(1)
    // Both proposals sit in the single global queue.
    expect(useCanvasStore.getState().pendingWrites).toHaveLength(2)
  })

  // ── Approve (applyProposal): the ONLY write path ─────────────────────

  test('C3-UNIT-005: applyProposal (Approve) writes EXACTLY ONCE then removes', async () => {
    const id = useCanvasStore.getState().enqueueWriteProposal({
      path: 'Resources/notes/n.md',
      contents: 'hello',
    })
    const ok = await useCanvasStore.getState().applyProposal(id)

    expect(ok).toBe(true)
    expect(mockWriteCanvasFile).toHaveBeenCalledTimes(1)
    expect(mockWriteCanvasFile).toHaveBeenCalledWith(
      '/Users/test/Orion/vaults/uid123/Resources/notes/n.md',
      'hello',
    )
    expect(useCanvasStore.getState().pendingWrites).toHaveLength(0)
  })

  test('C3-UNIT-006: applyProposal is a no-op for an unknown id', async () => {
    const ok = await useCanvasStore.getState().applyProposal('wp-nope')
    expect(ok).toBe(false)
    expect(mockWriteCanvasFile).toHaveBeenCalledTimes(0)
  })

  // ── Reject (discardProposal): no write ───────────────────────────────

  test('C3-UNIT-007: discardProposal (Reject) removes with NO write', () => {
    const id = useCanvasStore.getState().enqueueWriteProposal({
      path: 'Inbox/z.md',
      contents: 'body',
    })
    useCanvasStore.getState().discardProposal(id)
    expect(useCanvasStore.getState().pendingWrites).toHaveLength(0)
    expect(mockWriteCanvasFile).toHaveBeenCalledTimes(0)
  })

  // ── Request changes: transitions WITHOUT writing or discarding ───────

  test('C3-UNIT-008: requestChangesProposal transitions to changes-requested WITHOUT writing or discarding', () => {
    const id = useCanvasStore.getState().enqueueWriteProposal({
      path: 'Inbox/draft.md',
      contents: 'first draft',
    })

    useCanvasStore.getState().requestChangesProposal(id, 'Tighten the intro')

    const proposals = useCanvasStore.getState().pendingWrites
    // Still in the queue — NOT discarded.
    expect(proposals).toHaveLength(1)
    expect(proposals[0].status).toBe('changes-requested')
    expect(proposals[0].changeRequest).toBe('Tighten the intro')
    // NEVER writes.
    expect(mockWriteCanvasFile).toHaveBeenCalledTimes(0)
  })

  test('C3-UNIT-009: requestChangesProposal with no feedback still flags the proposal', () => {
    const id = useCanvasStore.getState().enqueueWriteProposal({
      path: 'Inbox/draft2.md',
      contents: 'body',
    })
    useCanvasStore.getState().requestChangesProposal(id)
    const p = useCanvasStore.getState().pendingWrites[0]
    expect(p.status).toBe('changes-requested')
    expect(p.changeRequest).toBeUndefined()
    expect(mockWriteCanvasFile).toHaveBeenCalledTimes(0)
  })

  test('C3-UNIT-010: requestChangesProposal is a no-op for an unknown id', () => {
    const id = useCanvasStore.getState().enqueueWriteProposal({
      path: 'Inbox/keep.md',
      contents: 'body',
    })
    useCanvasStore.getState().requestChangesProposal('wp-nope', 'x')
    // The real proposal is untouched and still pending.
    const p = useCanvasStore.getState().pendingWrites.find((x) => x.proposalId === id)
    expect(p?.status).toBe('pending')
  })

  // ── editProposal clears a change-request (returns to pending) ─────────

  test('C3-UNIT-011: editing contents returns a changes-requested proposal to pending', () => {
    const id = useCanvasStore.getState().enqueueWriteProposal({
      path: 'Inbox/iter.md',
      contents: 'v1',
    })
    useCanvasStore.getState().requestChangesProposal(id, 'fix it')
    expect(useCanvasStore.getState().pendingWrites[0].status).toBe(
      'changes-requested',
    )

    useCanvasStore.getState().editProposal(id, { contents: 'v2' })
    const p = useCanvasStore.getState().pendingWrites[0]
    expect(p.contents).toBe('v2')
    expect(p.status).toBe('pending')
    expect(p.changeRequest).toBeUndefined()
  })

  // ── global (not per-canvas) queue ────────────────────────────────────

  test('C3-UNIT-012: pendingWrites is GLOBAL — proposals persist across canvas switch', () => {
    const id = useCanvasStore.getState().enqueueWriteProposal({
      path: 'a.md',
      contents: '1',
    })
    const c2 = useCanvasStore.getState().createCanvas()
    // Switching canvases does NOT clear the global write queue.
    expect(useCanvasStore.getState().pendingWrites).toHaveLength(1)
    useCanvasStore.getState().switchCanvas(c2)
    const p = useCanvasStore.getState().pendingWrites.find((x) => x.proposalId === id)
    expect(p).toBeDefined()
  })
})
