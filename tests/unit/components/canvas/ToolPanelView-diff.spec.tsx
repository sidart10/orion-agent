/**
 * ToolPanelView `diff` case (Track C3) — the canvas `diff` tool-panel renders the
 * live Diff/Approval queue (replacing the C2 placeholder stub).
 *
 * Asserts (VAL-C3-1):
 *   - type="diff" renders the DiffApprovalPanel (not the "coming in C3" stub)
 *   - a queued proposal is visible through the diff tool-panel
 *   - non-diff types still render the typed placeholder stub
 */

import { render, screen } from '@testing-library/react'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import '@testing-library/jest-dom'

vi.mock('@/lib/canvas/file-io', () => ({
  writeCanvasFile: vi.fn(async () => undefined),
  readCanvasFile: vi.fn(async () => ({ content: '', format: 'text' as const })),
}))

vi.mock('@/lib/path-service', () => ({
  isPathServiceReady: vi.fn(() => true),
  resolveVaultPath: (p: string) => `/Users/test/Orion/vaults/uid123/${p}`,
}))

import { ToolPanelView } from '@/components/canvas/ToolPanelView'
import { useCanvasStore } from '@/stores/canvasStore'

beforeEach(() => {
  vi.clearAllMocks()
  useCanvasStore.getState().reset()
})

describe('ToolPanelView diff case (Track C3)', () => {
  it('renders the Diff/Approval queue for type="diff" (not the C3 stub)', () => {
    render(<ToolPanelView type="diff" />)

    // The live panel is present...
    expect(screen.getByTestId('diff-approval-panel')).toBeInTheDocument()
    // ...and the placeholder "coming in C3" stub is NOT.
    expect(screen.queryByText(/coming in C3/i)).not.toBeInTheDocument()
  })

  it('surfaces a queued proposal through the diff tool-panel', () => {
    useCanvasStore.getState().enqueueWriteProposal({
      path: 'Resources/notes/recipe.html',
      contents: '<h1>Recipe</h1>',
    })

    render(<ToolPanelView type="diff" />)

    expect(screen.getByTestId('diff-approval-panel')).toBeInTheDocument()
    expect(screen.getByText('Resources/notes/recipe.html')).toBeInTheDocument()
    expect(screen.getByTestId('diff-approval-approve')).toBeInTheDocument()
  })

  it('still renders the typed placeholder for non-diff panel types', () => {
    render(<ToolPanelView type="terminal" />)
    expect(screen.getByText(/coming in C5/i)).toBeInTheDocument()
    expect(screen.queryByTestId('diff-approval-panel')).not.toBeInTheDocument()
  })
})
