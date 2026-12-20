/**
 * InstructionsCard unit tests — renders the relabeled row + provenance meta, and
 * opens the resolved absolute CLAUDE.md in `document` mode (abs / home-rel / ~/).
 *
 * Source: PLAN-right-sidebar-redesign-2026-06-04 D2 (TASK-002).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

const openFileMock = vi.fn()

vi.mock('@/stores/canvasStore', () => ({
  useCanvasStore: (selector: (s: { openFile: typeof openFileMock }) => unknown) =>
    selector({ openFile: openFileMock }),
}))

vi.mock('@/lib/path-service', () => ({
  getHomeDir: vi.fn().mockReturnValue('/Users/test'),
  resolveTilde: vi.fn((p: string) => p.replace(/^~/, '/Users/test')),
  isPathServiceReady: vi.fn().mockReturnValue(true),
}))

import { InstructionsCard } from '@/components/context/InstructionsCard'

beforeEach(() => {
  vi.clearAllMocks()
})

describe('InstructionsCard', () => {
  it('renders the relabeled Instructions row with provenance meta', () => {
    render(<InstructionsCard projectDirectory="/abs/project" />)
    // card title + row label both say "Instructions"
    expect(screen.getAllByText('Instructions').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('CLAUDE.md · always loaded')).toBeInTheDocument()
  })

  it('opens the absolute CLAUDE.md in document mode on click', () => {
    render(<InstructionsCard projectDirectory="/abs/project" />)
    fireEvent.click(screen.getByTestId('instructions-row'))
    expect(openFileMock).toHaveBeenCalledWith('/abs/project/CLAUDE.md', 'document')
  })

  it('resolves a home-relative project dir before opening', () => {
    render(<InstructionsCard projectDirectory="Orion/Projects/foo" />)
    fireEvent.click(screen.getByTestId('instructions-row'))
    expect(openFileMock).toHaveBeenCalledWith(
      '/Users/test/Orion/Projects/foo/CLAUDE.md',
      'document',
    )
  })

  it('resolves a ~/-prefixed project dir', () => {
    render(<InstructionsCard projectDirectory="~/Orion/Projects/foo" />)
    fireEvent.click(screen.getByTestId('instructions-row'))
    expect(openFileMock).toHaveBeenCalledWith(
      '/Users/test/Orion/Projects/foo/CLAUDE.md',
      'document',
    )
  })
})
