/**
 * Tests for UniversalSelectionToolbar component
 *
 * Verifies rendering, button visibility, and click handlers for
 * the floating toolbar that appears on canvas selections.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { UniversalSelectionToolbar } from '@/components/canvas/UniversalSelectionToolbar'
import { useCanvasStore } from '@/stores/canvasStore'
import { usePendingPromptStore } from '@/stores/pendingPromptStore'
import type { TextSelection, ImageRegionSelection } from '@/types/canvas-selection'

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

// Mock @floating-ui/react-dom — JSDOM has no layout, just render inline
vi.mock('@floating-ui/react-dom', () => ({
  useFloating: () => ({
    refs: { setFloating: vi.fn(), setReference: vi.fn() },
    floatingStyles: { position: 'absolute' as const, top: 0, left: 0 },
  }),
  offset: () => ({}),
  flip: () => ({}),
  shift: () => ({}),
  autoUpdate: vi.fn(),
}))

// Mock lucide-react icons to simple spans
vi.mock('lucide-react', () => ({
  MessageSquareShare: (props: Record<string, unknown>) => (
    <span data-testid="icon-send" {...props} />
  ),
  Copy: (props: Record<string, unknown>) => (
    <span data-testid="icon-copy" {...props} />
  ),
  Sparkles: (props: Record<string, unknown>) => (
    <span data-testid="icon-sparkles" {...props} />
  ),
  Check: (props: Record<string, unknown>) => (
    <span data-testid="icon-check" {...props} />
  ),
}))

// Mock the clipboard utility so useCopyState works in JSDOM
vi.mock('@/lib/utils/clipboard', () => ({
  copyToClipboard: vi.fn().mockResolvedValue(undefined),
}))

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const defaultRect = { x: 100, y: 50, width: 200, height: 20 }

function setTextSelection(text: string, sourceMode: 'document' | 'code' | 'pdf' = 'document') {
  const sel: TextSelection = { type: 'text', text, sourceMode }
  useCanvasStore.setState({ selection: sel, selectionRect: defaultRect })
}

function setImageSelection(opts?: { croppedBase64?: string; mimeType?: string }) {
  const sel: ImageRegionSelection = {
    type: 'image-region',
    imagePath: '/path/to/image.png',
    region: { x: 10, y: 20, width: 100, height: 50 },
    ...opts,
  }
  useCanvasStore.setState({ selection: sel, selectionRect: defaultRect })
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('UniversalSelectionToolbar', () => {
  beforeEach(() => {
    useCanvasStore.setState({ selection: null, selectionRect: null })
    usePendingPromptStore.setState({ pending: null })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('renders nothing when there is no selection', () => {
    const { container } = render(<UniversalSelectionToolbar />)
    expect(container.innerHTML).toBe('')
  })

  it('shows "Send to Chat" button for text selection', () => {
    setTextSelection('Hello world')
    render(<UniversalSelectionToolbar />)

    const btn = screen.getByTestId('selection-send-to-chat')
    expect(btn).toBeDefined()
    expect(btn.textContent).toContain('Send to Chat')
  })

  it('shows "Copy" button for text selection with non-empty text', () => {
    setTextSelection('Hello world')
    render(<UniversalSelectionToolbar />)

    const btn = screen.getByTestId('selection-copy')
    expect(btn).toBeDefined()
    expect(btn.textContent).toContain('Copy')
  })

  it('does NOT show "Edit with AI" button for text selection', () => {
    setTextSelection('Hello world')
    render(<UniversalSelectionToolbar />)

    const btn = screen.queryByTestId('selection-edit-with-ai')
    expect(btn).toBeNull()
  })

  it('shows "Edit with AI" button for image-region selection', () => {
    setImageSelection({ croppedBase64: 'abc', mimeType: 'image/png' })
    render(<UniversalSelectionToolbar />)

    const btn = screen.getByTestId('selection-edit-with-ai')
    expect(btn).toBeDefined()
    expect(btn.textContent).toContain('Edit')
  })

  it('does NOT show "Copy" button for image-region selection (empty text)', () => {
    setImageSelection()
    render(<UniversalSelectionToolbar />)

    // Image regions have empty copyable text, so Copy should not render
    const btn = screen.queryByTestId('selection-copy')
    expect(btn).toBeNull()
  })

  it('"Send to Chat" click sets pending prompt and clears selection', () => {
    setTextSelection('Hello world', 'document')
    render(<UniversalSelectionToolbar />)

    fireEvent.click(screen.getByTestId('selection-send-to-chat'))

    // Pending prompt should be set
    const pending = usePendingPromptStore.getState().pending
    expect(pending).not.toBeNull()
    expect(pending!.message).toBe('[Selected Text]\nHello world')

    // Selection should be cleared
    const storeSelection = useCanvasStore.getState().selection
    expect(storeSelection).toBeNull()
  })

  it('"Copy" click calls clipboard with selection text', async () => {
    const { copyToClipboard } = await import('@/lib/utils/clipboard')
    setTextSelection('Copy me')
    render(<UniversalSelectionToolbar />)

    await act(async () => {
      fireEvent.click(screen.getByTestId('selection-copy'))
    })

    expect(copyToClipboard).toHaveBeenCalledWith('Copy me')
  })

  it('has correct accessibility attributes', () => {
    setTextSelection('accessible text')
    render(<UniversalSelectionToolbar />)

    const toolbar = screen.getByTestId('universal-selection-toolbar')
    expect(toolbar.getAttribute('role')).toBe('toolbar')
    expect(toolbar.getAttribute('aria-label')).toBe('Selection actions')
  })

  it('renders nothing after selection is cleared', () => {
    setTextSelection('temporary')
    const { container, rerender } = render(<UniversalSelectionToolbar />)

    // Toolbar should be visible
    expect(screen.getByTestId('universal-selection-toolbar')).toBeDefined()

    // Clear selection inside act to avoid React warning
    act(() => {
      useCanvasStore.setState({ selection: null, selectionRect: null })
    })
    rerender(<UniversalSelectionToolbar />)

    // Toolbar should be gone
    expect(container.innerHTML).toBe('')
  })
})
