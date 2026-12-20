/**
 * CanvasSelectionChip + selection-context wiring tests — IMPL-026 (P9)
 *
 * Covers the second half of P9: once the visual editor captures a selection,
 * a dismissable chip appears, and on the next message submit a structured
 * <canvas_selection> block is folded into the user's message, then the
 * selection is cleared.
 *
 * Test surfaces:
 *   - CanvasSelectionChip: render when a selection is set, label derivation,
 *     dismiss wiring, Lucide MousePointer icon, design-token classes.
 *   - buildSelectionContextBlock: serializes the SelectionSelectInput verbatim
 *     into a <canvas_selection>{JSON}</canvas_selection> block (the prepended
 *     payload). A "no selection" path is exercised at the consumer level.
 *   - canvasStore.clearLastSelection: clears lastSelection (chip-dismiss +
 *     clear-after-send action), distinct from clearSelection (marquee).
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  CanvasSelectionChip,
  describeSelection,
} from '@/components/chat/CanvasSelectionChip'
import { buildSelectionContextBlock } from '@/lib/sdk/streaming-session'
import { useCanvasStore } from '@/stores/canvasStore'
import type { SelectionSelectInput } from '@/lib/canvas/bridge'

const SELECTION: SelectionSelectInput = {
  selector: 'div.card > button.primary',
  computedStyle: { fontWeight: '400' },
  dataAttrs: { 'data-id': '7' },
  sourceFile: 'Projects/site/index.html',
  textContent: 'Click me',
}

describe('CanvasSelectionChip', () => {
  it('renders when a selection is provided, with the MousePointer icon and derived label', () => {
    render(<CanvasSelectionChip selection={SELECTION} onDismiss={() => {}} />)

    const chip = screen.getByTestId('canvas-selection-chip')
    expect(chip).toBeInTheDocument()
    // Label derives the picked (right-most) element: button.primary.
    expect(chip).toHaveTextContent('Element selected: button.primary')
    // Lucide MousePointer renders an inline <svg> (the only svg sibling of the label).
    expect(chip.querySelector('svg')).not.toBeNull()
  })

  it('dismiss button fires onDismiss exactly once (clears without sending)', async () => {
    const user = userEvent.setup()
    const onDismiss = vi.fn()
    render(<CanvasSelectionChip selection={SELECTION} onDismiss={onDismiss} />)

    await user.click(screen.getByTestId('canvas-selection-chip-dismiss'))
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('uses orion-gold active-state tokens (no raw Tailwind colors)', () => {
    render(<CanvasSelectionChip selection={SELECTION} onDismiss={() => {}} />)
    const chip = screen.getByTestId('canvas-selection-chip')
    expect(chip).toHaveClass('bg-orion-gold/20')
    expect(chip).toHaveClass('text-orion-gold')
    // No raw color / rounded / dark-variant leakage on the chip element.
    expect(chip.className).not.toMatch(/text-gray-|bg-gray-|text-blue-|bg-blue-|dark:|rounded-/)
  })

  it('describeSelection derives <tag.class> from the right-most simple selector', () => {
    expect(describeSelection({ selector: 'div.card > button.primary' })).toBe('button.primary')
    expect(describeSelection({ selector: '#hero h1' })).toBe('h1')
    expect(describeSelection({ selector: 'section' })).toBe('section')
    expect(describeSelection({ selector: '.standalone' })).toBe('.standalone')
    expect(describeSelection({ selector: '' })).toBe('element')
  })
})

describe('buildSelectionContextBlock', () => {
  it('serializes the selection into a <canvas_selection>{JSON}</canvas_selection> block', () => {
    const block = buildSelectionContextBlock(SELECTION)
    expect(block.startsWith('<canvas_selection>')).toBe(true)
    expect(block).toContain('</canvas_selection>')
    // The JSON payload is the verbatim SelectionSelectInput.
    const json = block
      .replace('<canvas_selection>', '')
      .replace('</canvas_selection>', '')
      .trim()
    expect(JSON.parse(json)).toEqual(SELECTION)
  })

  it('produces a block that, prepended to a message, contains BOTH the block and the user text', () => {
    const userText = 'make this bolder'
    const outgoing = `${buildSelectionContextBlock(SELECTION)}${userText}`
    expect(outgoing).toContain('<canvas_selection>')
    expect(outgoing).toContain('"selector":"div.card > button.primary"')
    expect(outgoing).toContain('make this bolder')
    // The block precedes the user instruction.
    expect(outgoing.indexOf('<canvas_selection>')).toBeLessThan(outgoing.indexOf('make this bolder'))
  })
})

describe('canvasStore.clearLastSelection', () => {
  it('records then clears lastSelection without touching the marquee selection', () => {
    const store = useCanvasStore.getState()
    store.recordSelection(SELECTION)
    expect(useCanvasStore.getState().lastSelection).toEqual(SELECTION)

    useCanvasStore.getState().clearLastSelection()
    expect(useCanvasStore.getState().lastSelection).toBeNull()
    // Marquee selection is a distinct concept — unaffected.
    expect(useCanvasStore.getState().selection).toBeNull()
  })
})
