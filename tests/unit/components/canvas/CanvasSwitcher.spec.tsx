/**
 * CanvasSwitcher Component Tests
 * ISS-20260612-003: the Canvas N pill strip moved from ChatHeader into the
 * canvas panel chrome. Carries forward the Track C5 review-fix #4 coverage
 * (remove × affordance, last-canvas guard) that previously lived in
 * ChatHeader.spec.tsx, plus the new-canvas "+" labeling.
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { CanvasSwitcher } from '@/components/canvas/CanvasSwitcher'
import { useCanvasStore } from '@/stores/canvasStore'

describe('CanvasSwitcher Component', () => {
  beforeEach(() => {
    useCanvasStore.getState().reset()
  })

  it('CANVASSWITCHER-001: renders nothing when no canvases exist', () => {
    const { container } = render(<CanvasSwitcher />)
    expect(container).toBeEmptyDOMElement()
  })

  it('CANVASSWITCHER-002: renders a pill per canvas with the active one highlighted', () => {
    useCanvasStore.getState().openFile('/path/to/a.md', 'document') // Canvas 1
    useCanvasStore.getState().createCanvas() // Canvas 2 (active)
    render(<CanvasSwitcher />)

    expect(screen.getByTestId('canvas-pills')).toBeInTheDocument()
    expect(screen.getByTestId('canvas-pill-1')).toHaveAttribute('aria-selected', 'false')
    expect(screen.getByTestId('canvas-pill-2')).toHaveAttribute('aria-selected', 'true')
  })

  it('CANVASSWITCHER-003: clicking an inactive pill switches to that canvas', () => {
    useCanvasStore.getState().openFile('/path/to/a.md', 'document') // Canvas 1
    useCanvasStore.getState().createCanvas() // Canvas 2 (active)
    render(<CanvasSwitcher />)

    fireEvent.click(screen.getByTestId('canvas-pill-1'))
    const state = useCanvasStore.getState()
    const active = state.canvases.find((c) => c.id === state.activeCanvasId)
    expect(active?.ordinal).toBe(1)
  })

  it('CANVASSWITCHER-004: the "+" is labeled New canvas (aria + tooltip) and creates one', () => {
    useCanvasStore.getState().openFile('/path/to/a.md', 'document') // Canvas 1
    render(<CanvasSwitcher />)

    const add = screen.getByTestId('canvas-pill-add')
    expect(add).toHaveAttribute('aria-label', 'New canvas')
    expect(add).toHaveAttribute('title', 'New canvas')

    fireEvent.click(add)
    expect(useCanvasStore.getState().canvases).toHaveLength(2)
  })

  // Track C5 review fix #4 — the canvas pills must offer a remove (×) control,
  // hidden/suppressed for the LAST canvas (there must always be one).
  describe('remove (×) affordance', () => {
    it('CANVASSWITCHER-005: hides the × when only one canvas exists (last-canvas guard)', () => {
      useCanvasStore.getState().openFile('/path/to/a.md', 'document')
      render(<CanvasSwitcher />)

      expect(screen.getByTestId('canvas-pill-1')).toBeInTheDocument()
      expect(screen.queryByTestId('canvas-pill-close-1')).not.toBeInTheDocument()
    })

    it('CANVASSWITCHER-006: renders a × per pill once two+ canvases exist', () => {
      useCanvasStore.getState().openFile('/path/to/a.md', 'document') // Canvas 1
      useCanvasStore.getState().createCanvas() // Canvas 2 (active)
      render(<CanvasSwitcher />)

      expect(screen.getByTestId('canvas-pill-close-1')).toBeInTheDocument()
      expect(screen.getByTestId('canvas-pill-close-2')).toBeInTheDocument()
    })

    it('CANVASSWITCHER-007: clicking × removes that canvas (and does NOT switch to it)', () => {
      useCanvasStore.getState().openFile('/path/to/a.md', 'document') // Canvas 1
      const c2Id = useCanvasStore.getState().createCanvas() // Canvas 2 (active)
      expect(useCanvasStore.getState().canvases).toHaveLength(2)

      render(<CanvasSwitcher />)
      fireEvent.click(screen.getByTestId('canvas-pill-close-2'))

      const state = useCanvasStore.getState()
      expect(state.canvases).toHaveLength(1)
      expect(state.canvases.some((c) => c.id === c2Id)).toBe(false)
    })

    it('CANVASSWITCHER-008: the × uses muted→error tokens, never gold (one gold action stays the active pill)', () => {
      useCanvasStore.getState().openFile('/path/to/a.md', 'document') // Canvas 1
      useCanvasStore.getState().createCanvas() // Canvas 2 (active)
      render(<CanvasSwitcher />)

      // Inactive pill's × is the muted ghost.
      const closeInactive = screen.getByTestId('canvas-pill-close-1')
      expect(closeInactive).toHaveClass('text-orion-fg-muted')
      expect(closeInactive).toHaveClass('hover:text-orion-error')
      expect(closeInactive.className).not.toContain('bg-orion-gold')
      expect(closeInactive.className).not.toContain('text-orion-gold')
    })

    it('CANVASSWITCHER-009: removing down to one canvas re-suppresses the × (guard re-applies)', () => {
      useCanvasStore.getState().openFile('/path/to/a.md', 'document') // Canvas 1
      useCanvasStore.getState().createCanvas() // Canvas 2 (active)

      const { rerender } = render(<CanvasSwitcher />)
      fireEvent.click(screen.getByTestId('canvas-pill-close-2'))
      rerender(<CanvasSwitcher />)

      // Back to one canvas — no × controls.
      expect(screen.queryByTestId('canvas-pill-close-1')).not.toBeInTheDocument()
      expect(screen.queryByTestId('canvas-pill-close-2')).not.toBeInTheDocument()
    })
  })
})
