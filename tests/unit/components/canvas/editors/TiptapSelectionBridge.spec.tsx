/**
 * TiptapSelectionBridge Tests
 *
 * Tests the renderless component that bridges Tiptap editor text selections
 * to the canvas selection store for the Universal Selection Toolbar.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import { act } from 'react'
import { TiptapSelectionBridge } from '@/components/canvas/editors/TiptapSelectionBridge'
import { useCanvasStore } from '@/stores/canvasStore'

// ---------------------------------------------------------------------------
// Mock Editor Factory
// ---------------------------------------------------------------------------

interface MockEditorOpts {
  empty?: boolean
  from?: number
  to?: number
  text?: string
  isDestroyed?: boolean
}

function createMockEditor(opts: MockEditorOpts = {}) {
  const listeners: Record<string, Function[]> = {}
  const empty = opts.empty ?? false
  const from = opts.from ?? 0
  const to = opts.to ?? (empty ? 0 : 10)
  return {
    isDestroyed: opts.isDestroyed ?? false,
    state: {
      selection: { from, to, empty },
      doc: {
        textBetween: vi.fn().mockReturnValue(opts.text ?? 'selected text'),
      },
    },
    on: vi.fn((event: string, cb: Function) => {
      listeners[event] = listeners[event] || []
      listeners[event].push(cb)
    }),
    off: vi.fn((event: string, cb: Function) => {
      listeners[event] = (listeners[event] || []).filter((l) => l !== cb)
    }),
    /** Test helper: fire a named event */
    __emit(event: string) {
      ;(listeners[event] || []).forEach((cb) => cb())
    },
    /** Test helper: inspect registered listeners */
    __listeners: listeners,
  }
}

// ---------------------------------------------------------------------------
// Mock window.getSelection
// ---------------------------------------------------------------------------

const mockRangeBoundingRect = {
  x: 100,
  y: 50,
  width: 200,
  height: 20,
  top: 50,
  left: 100,
  right: 300,
  bottom: 70,
}
const mockRange = {
  getBoundingClientRect: () => mockRangeBoundingRect,
}
const mockWindowSelection = {
  rangeCount: 1,
  getRangeAt: () => mockRange,
  isCollapsed: false,
}

// ---------------------------------------------------------------------------
// Mock containerRef
// ---------------------------------------------------------------------------

const containerBoundingRect = {
  x: 0,
  y: 0,
  width: 800,
  height: 600,
  top: 0,
  left: 0,
  right: 800,
  bottom: 600,
}
const mockContainerRef = {
  current: {
    getBoundingClientRect: () => containerBoundingRect,
  } as unknown as HTMLElement,
}

// ---------------------------------------------------------------------------
// Suite
// ---------------------------------------------------------------------------

describe('TiptapSelectionBridge', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(window, 'getSelection').mockReturnValue(
      mockWindowSelection as unknown as Selection,
    )
    // Reset canvas store selection state
    useCanvasStore.getState().clearSelection()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    cleanup()
  })

  // ---- Test 1: Registers selectionUpdate listener on mount ----

  it('registers selectionUpdate listener on mount', () => {
    const editor = createMockEditor()
    render(
      <TiptapSelectionBridge
        editor={editor as any}
        containerRef={mockContainerRef}
      />,
    )

    expect(editor.on).toHaveBeenCalledWith(
      'selectionUpdate',
      expect.any(Function),
    )
  })

  // ---- Test 2: Unregisters listener on unmount ----

  it('unregisters selectionUpdate listener on unmount', () => {
    const editor = createMockEditor()
    const { unmount } = render(
      <TiptapSelectionBridge
        editor={editor as any}
        containerRef={mockContainerRef}
      />,
    )

    unmount()

    expect(editor.off).toHaveBeenCalledWith(
      'selectionUpdate',
      expect.any(Function),
    )
  })

  // ---- Test 3: Sets selection in store when editor has non-empty selection ----

  it('sets selection in store when editor has non-empty selection', () => {
    const editor = createMockEditor({ text: 'Hello world' })
    render(
      <TiptapSelectionBridge
        editor={editor as any}
        containerRef={mockContainerRef}
      />,
    )

    act(() => {
      editor.__emit('selectionUpdate')
      vi.advanceTimersByTime(200)
    })

    const { selection, selectionRect } = useCanvasStore.getState()
    expect(selection).toEqual({
      type: 'text',
      text: 'Hello world',
      sourceMode: 'document',
    })
    expect(selectionRect).toEqual({
      x: 100,
      y: 50,
      width: 200,
      height: 20,
    })
  })

  // ---- Test 4: Clears selection when editor selection is empty ----

  it('clears selection when editor selection is empty', () => {
    // First set a selection so we can verify it gets cleared
    useCanvasStore.getState().setSelection(
      { type: 'text', text: 'existing', sourceMode: 'document' },
      { x: 0, y: 0, width: 100, height: 20 },
    )

    const editor = createMockEditor({ empty: true })
    render(
      <TiptapSelectionBridge
        editor={editor as any}
        containerRef={mockContainerRef}
      />,
    )

    act(() => {
      editor.__emit('selectionUpdate')
      vi.advanceTimersByTime(200)
    })

    expect(useCanvasStore.getState().selection).toBeNull()
    expect(useCanvasStore.getState().selectionRect).toBeNull()
  })

  // ---- Test 5: Clears selection when selected text is whitespace only ----

  it('clears selection when selected text is whitespace only', () => {
    useCanvasStore.getState().setSelection(
      { type: 'text', text: 'existing', sourceMode: 'document' },
      { x: 0, y: 0, width: 100, height: 20 },
    )

    const editor = createMockEditor({ text: '   \n  \t  ' })
    render(
      <TiptapSelectionBridge
        editor={editor as any}
        containerRef={mockContainerRef}
      />,
    )

    act(() => {
      editor.__emit('selectionUpdate')
      vi.advanceTimersByTime(200)
    })

    expect(useCanvasStore.getState().selection).toBeNull()
    expect(useCanvasStore.getState().selectionRect).toBeNull()
  })

  // ---- Test 6: Debounces rapid selection updates ----

  it('debounces rapid selection updates (only 1 store update for 3 rapid events)', () => {
    const editor = createMockEditor({ text: 'debounced text' })
    const setSelectionSpy = vi.spyOn(
      useCanvasStore.getState(),
      'setSelection',
    )

    render(
      <TiptapSelectionBridge
        editor={editor as any}
        containerRef={mockContainerRef}
      />,
    )

    act(() => {
      // Fire 3 events rapidly (within debounce window)
      editor.__emit('selectionUpdate')
      vi.advanceTimersByTime(50)
      editor.__emit('selectionUpdate')
      vi.advanceTimersByTime(50)
      editor.__emit('selectionUpdate')
      // Now advance past debounce threshold
      vi.advanceTimersByTime(200)
    })

    // Only 1 setSelection call — debounce collapsed the 3 events
    expect(setSelectionSpy).toHaveBeenCalledTimes(1)
    setSelectionSpy.mockRestore()
  })

  // ---- Test 7: Does nothing if editor is null ----

  it('does nothing if editor is null', () => {
    const { container } = render(
      <TiptapSelectionBridge editor={null} containerRef={mockContainerRef} />,
    )

    // Should render nothing (returns null)
    expect(container.innerHTML).toBe('')
    // No store state changed
    expect(useCanvasStore.getState().selection).toBeNull()
  })

  // ---- Test 8: Does nothing if editor.isDestroyed is true ----

  it('does nothing if editor.isDestroyed is true', () => {
    const editor = createMockEditor({ isDestroyed: true })
    render(
      <TiptapSelectionBridge
        editor={editor as any}
        containerRef={mockContainerRef}
      />,
    )

    // Should NOT register any listener
    expect(editor.on).not.toHaveBeenCalled()
  })

  // ---- Test 9: Returns null (renderless) ----

  it('returns null (renderless component)', () => {
    const editor = createMockEditor()
    const { container } = render(
      <TiptapSelectionBridge
        editor={editor as any}
        containerRef={mockContainerRef}
      />,
    )

    expect(container.innerHTML).toBe('')
  })

  // ---- Test 10: Computes relative rect when container has offset ----

  it('computes selection rect relative to container', () => {
    const offsetContainer = {
      current: {
        getBoundingClientRect: () => ({
          x: 50,
          y: 100,
          width: 800,
          height: 600,
          top: 100,
          left: 50,
          right: 850,
          bottom: 700,
        }),
      } as unknown as HTMLElement,
    }

    const editor = createMockEditor({ text: 'offset text' })
    render(
      <TiptapSelectionBridge
        editor={editor as any}
        containerRef={offsetContainer}
      />,
    )

    act(() => {
      editor.__emit('selectionUpdate')
      vi.advanceTimersByTime(200)
    })

    const { selectionRect } = useCanvasStore.getState()
    // rangeRect.x=100 - containerRect.x=50 = 50
    // rangeRect.y=50 - containerRect.y=100 = -50
    expect(selectionRect).toEqual({
      x: 50,
      y: -50,
      width: 200,
      height: 20,
    })
  })
})
