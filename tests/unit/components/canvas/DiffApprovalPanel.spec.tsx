/**
 * DiffApprovalPanel tests (Track C3 — the AI-WITH-YOU seam UI).
 *
 * The panel is the CONSUMER UI for `canvasStore.pendingWrites` — the GLOBAL
 * queue of staged vault writes. It renders the multi-file queue, per-file diff
 * (Unified / Before / After), and the three user-owned actions.
 *
 * Asserts (VAL-C3-1):
 *   - empty state renders when the queue is empty
 *   - a multi-proposal queue renders one row per proposal
 *   - the selected proposal shows its diff + provenance
 *   - Approve triggers EXACTLY ONE filesystem write, then removes the proposal
 *   - Reject removes the proposal with NO write
 *   - Request changes transitions the proposal to changes-requested WITHOUT
 *     writing and WITHOUT discarding
 *   - GATE: exactly ONE gold (primary) action per view — Approve. Reject and
 *     Request-changes are NOT gold.
 */

import { render, screen, waitFor, within } from '@testing-library/react'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import '@testing-library/jest-dom'

// The ONLY write path the store uses (applyProposal) + the diff's current-file read.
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

import { DiffApprovalPanel } from '@/components/canvas/DiffApprovalPanel'
import { useCanvasStore } from '@/stores/canvasStore'

beforeEach(() => {
  vi.clearAllMocks()
  mockReadCanvasFile.mockResolvedValue({ content: '', format: 'text' })
  useCanvasStore.getState().reset()
})

describe('DiffApprovalPanel (Track C3)', () => {
  it('renders the empty state when the queue is empty', () => {
    render(<DiffApprovalPanel />)
    const panel = screen.getByTestId('diff-approval-panel')
    expect(panel).toHaveAttribute('data-empty', 'true')
    expect(screen.getByText('No proposed writes')).toBeInTheDocument()
  })

  it('renders one queue row per proposal (multi-file queue)', () => {
    useCanvasStore
      .getState()
      .enqueueWriteProposal({ path: 'Projects/README.md', contents: 'a' })
    useCanvasStore
      .getState()
      .enqueueWriteProposal({ path: 'Projects/index.html', contents: 'b' })

    render(<DiffApprovalPanel />)

    const items = screen.getAllByTestId('diff-approval-queue-item')
    expect(items).toHaveLength(2)
    expect(screen.getByTestId('diff-approval-queue-count')).toHaveTextContent('2')
    expect(screen.getByText('README.md')).toBeInTheDocument()
    expect(screen.getByText('index.html')).toBeInTheDocument()
  })

  it('shows the selected proposal diff + provenance', async () => {
    useCanvasStore.getState().setConversationId('conv-1')
    useCanvasStore.getState().enqueueWriteProposal({
      path: 'Resources/notes/recipe.html',
      contents: '<h1>Recipe</h1>',
      summary: 'Save the recipe',
    })

    render(<DiffApprovalPanel />)

    // Review head shows the full path + provenance + summary.
    expect(screen.getByText('Resources/notes/recipe.html')).toBeInTheDocument()
    expect(screen.getByText('Save the recipe')).toBeInTheDocument()
    const prov = screen.getByTestId('diff-approval-provenance')
    expect(prov).toHaveTextContent('New file')
    expect(prov).toHaveTextContent('this chat')

    // New file (read returns empty) — the unified diff renders the added line.
    await waitFor(() => {
      const diff = screen.getByTestId('diff-approval-diff')
      expect(within(diff).getByText(/Recipe/)).toBeInTheDocument()
    })
  })

  it('Approve triggers EXACTLY ONE write then removes the proposal', async () => {
    const user = userEvent.setup()
    useCanvasStore.getState().enqueueWriteProposal({
      path: 'Resources/notes/n.md',
      contents: 'hello',
    })

    render(<DiffApprovalPanel />)
    await user.click(screen.getByTestId('diff-approval-approve'))

    await waitFor(() => {
      expect(mockWriteCanvasFile).toHaveBeenCalledTimes(1)
    })
    expect(mockWriteCanvasFile).toHaveBeenCalledWith(
      '/Users/test/Orion/vaults/uid123/Resources/notes/n.md',
      'hello',
    )
    await waitFor(() => {
      expect(useCanvasStore.getState().pendingWrites).toHaveLength(0)
    })
  })

  it('Reject removes the proposal with NO write', async () => {
    const user = userEvent.setup()
    useCanvasStore.getState().enqueueWriteProposal({
      path: 'Inbox/x.md',
      contents: 'body',
    })

    render(<DiffApprovalPanel />)
    await user.click(screen.getByTestId('diff-approval-reject'))

    expect(useCanvasStore.getState().pendingWrites).toHaveLength(0)
    expect(mockWriteCanvasFile).toHaveBeenCalledTimes(0)
  })

  it('Request changes transitions to changes-requested WITHOUT writing or discarding', async () => {
    const user = userEvent.setup()
    useCanvasStore.getState().enqueueWriteProposal({
      path: 'Inbox/draft.md',
      contents: 'first draft',
    })

    render(<DiffApprovalPanel />)
    await user.click(screen.getByTestId('diff-approval-request-changes'))

    // Feedback composer reveals — type feedback and submit.
    const feedback = screen.getByTestId('diff-approval-request-feedback')
    await user.type(feedback, 'Tighten the intro')
    await user.click(screen.getByTestId('diff-approval-request-submit'))

    const proposals = useCanvasStore.getState().pendingWrites
    expect(proposals).toHaveLength(1) // still queued — not discarded
    expect(proposals[0].status).toBe('changes-requested')
    expect(proposals[0].changeRequest).toBe('Tighten the intro')
    expect(mockWriteCanvasFile).toHaveBeenCalledTimes(0) // never written

    // The changes-requested banner surfaces in the review.
    expect(
      screen.getByTestId('diff-approval-changes-requested-banner'),
    ).toBeInTheDocument()
  })

  it('switches the diff view between Unified / Before / After', async () => {
    const user = userEvent.setup()
    mockReadCanvasFile.mockResolvedValue({ content: 'old line', format: 'text' })
    useCanvasStore.getState().enqueueWriteProposal({
      path: 'Inbox/v.md',
      contents: 'new line',
    })

    render(<DiffApprovalPanel />)

    await waitFor(() => {
      expect(screen.getByTestId('diff-approval-diff')).toHaveAttribute(
        'data-view',
        'unified',
      )
    })

    await user.click(screen.getByTestId('diff-approval-view-before'))
    expect(screen.getByTestId('diff-approval-diff')).toHaveAttribute(
      'data-view',
      'before',
    )
    await waitFor(() => {
      const diff = screen.getByTestId('diff-approval-diff')
      expect(within(diff).getByText('old line')).toBeInTheDocument()
    })

    await user.click(screen.getByTestId('diff-approval-view-after'))
    expect(screen.getByTestId('diff-approval-diff')).toHaveAttribute(
      'data-view',
      'after',
    )
    await waitFor(() => {
      const diff = screen.getByTestId('diff-approval-diff')
      expect(within(diff).getByText('new line')).toBeInTheDocument()
    })
  })

  // ── AI-WITH-YOU GATE: exactly one gold action per view ────────────────

  it('GATE: exactly ONE gold (primary) action — Approve; Reject + Request-changes are NOT gold', () => {
    useCanvasStore
      .getState()
      .enqueueWriteProposal({ path: 'Inbox/gate.md', contents: 'x' })

    render(<DiffApprovalPanel />)

    const approve = screen.getByTestId('diff-approval-approve')
    const reject = screen.getByTestId('diff-approval-reject')
    const requestChanges = screen.getByTestId('diff-approval-request-changes')

    // The gold PRIMARY fill is the Button variant="default" signature: a solid
    // `bg-orion-gold` (no opacity/state modifier) PLUS dark `text-[#1A1A1A]`.
    // The `secondary` variant only TINTS gold on hover (`hover:bg-orion-gold/10`),
    // so a naive `bg-orion-gold` substring check would false-positive on it — the
    // dark-text-on-gold pairing is the precise discriminator.
    const isGoldPrimary = (el: HTMLElement) => {
      const cls = el.className
      return /(^|\s)bg-orion-gold(\s|$)/.test(cls) && cls.includes('text-[#1A1A1A]')
    }

    expect(isGoldPrimary(approve)).toBe(true)
    expect(isGoldPrimary(reject)).toBe(false)
    expect(isGoldPrimary(requestChanges)).toBe(false)

    // And there is exactly ONE gold-primary action button in the review head.
    const head = approve.closest('[data-testid="diff-approval-review"]')!
    const buttons = within(head as HTMLElement).getAllByRole('button')
    const goldButtons = buttons.filter((b) => isGoldPrimary(b as HTMLElement))
    expect(goldButtons).toHaveLength(1)
  })
})
