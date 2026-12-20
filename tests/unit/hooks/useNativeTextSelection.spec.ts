/**
 * useNativeTextSelection Tests
 *
 * TDD RED Phase: Tests for the native text selection hook.
 * This hook detects browser text selection within a container element
 * and emits SelectionEvents to canvasStore.
 *
 * Test Cases:
 * T1: Calls setSelection when text is selected within container
 * T2: Calls clearSelection when selection is collapsed/empty
 * T3: Ignores selection outside the container
 * T4: Debounces rapid selectionchange events (200ms)
 * T5: Does nothing when enabled=false
 * T6: Cleans up event listener on unmount
 * T7: Reports correct sourceMode ('code' or 'pdf')
 * T8: Computes selection rect relative to container
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act, cleanup } from '@testing-library/react'

// ── Mocks ──────────────────────────────────────────────────────────

const mockSetSelection = vi.fn()
const mockClearSelection = vi.fn()

vi.mock('@/stores/canvasStore', () => ({
  useCanvasStore: Object.assign(vi.fn(), {
    getState: () => ({
      setSelection: mockSetSelection,
      clearSelection: mockClearSelection,
    }),
  }),
}))

// ── Helpers ────────────────────────────────────────────────────────

function createMockContainer() {
  const el = document.createElement('div')
  document.body.appendChild(el)
  return el
}

function createMockRange(container: HTMLElement, text: string) {
  const textNode = document.createTextNode(text)
  container.appendChild(textNode)

  const range = document.createRange()
  range.selectNodeContents(textNode)

  // jsdom Range doesn't implement getBoundingClientRect — assign directly
  range.getBoundingClientRect = () => ({
    x: 50,
    y: 60,
    width: 200,
    height: 20,
    top: 60,
    left: 50,
    right: 250,
    bottom: 80,
    toJSON: () => ({}),
  })

  return { range, textNode }
}

function mockWindowSelection(range: Range | null, text: string = '') {
  const selection = {
    isCollapsed: !range || text === '',
    rangeCount: range ? 1 : 0,
    getRangeAt: vi.fn().mockReturnValue(range),
    toString: vi.fn().mockReturnValue(text),
  }
  vi.spyOn(window, 'getSelection').mockReturnValue(selection as unknown as Selection)
  return selection
}

// ── Tests ──────────────────────────────────────────────────────────

describe('useNativeTextSelection', () => {
  let container: HTMLElement

  beforeEach(() => {
    vi.useFakeTimers()
    container = createMockContainer()

    // Mock container getBoundingClientRect
    vi.spyOn(container, 'getBoundingClientRect').mockReturnValue({
      x: 10,
      y: 20,
      width: 800,
      height: 600,
      top: 20,
      left: 10,
      right: 810,
      bottom: 620,
      toJSON: () => ({}),
    })

    mockSetSelection.mockClear()
    mockClearSelection.mockClear()
  })

  afterEach(() => {
    vi.useRealTimers()
    cleanup()
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  async function loadHook() {
    const mod = await import('@/hooks/useNativeTextSelection')
    return mod.useNativeTextSelection
  }

  it('T1: calls setSelection when text is selected within container', async () => {
    const useNativeTextSelection = await loadHook()

    const ref = { current: container }
    renderHook(() => useNativeTextSelection({ containerRef: ref, sourceMode: 'code' }))

    const { range } = createMockRange(container, 'hello world')
    mockWindowSelection(range, 'hello world')

    // Fire selectionchange
    act(() => {
      document.dispatchEvent(new Event('selectionchange'))
    })

    // Advance debounce timer
    act(() => {
      vi.advanceTimersByTime(250)
    })

    expect(mockSetSelection).toHaveBeenCalledTimes(1)
    const [sel, rect] = mockSetSelection.mock.calls[0]
    expect(sel).toEqual({
      type: 'text',
      text: 'hello world',
      sourceMode: 'code',
    })
    // Rect should be relative to container (50-10=40, 60-20=40)
    expect(rect).toEqual({
      x: 40,
      y: 40,
      width: 200,
      height: 20,
    })
  })

  it('T2: calls clearSelection when selection is collapsed', async () => {
    const useNativeTextSelection = await loadHook()

    const ref = { current: container }
    renderHook(() => useNativeTextSelection({ containerRef: ref, sourceMode: 'code' }))

    mockWindowSelection(null, '')

    act(() => {
      document.dispatchEvent(new Event('selectionchange'))
    })
    act(() => {
      vi.advanceTimersByTime(250)
    })

    expect(mockClearSelection).toHaveBeenCalledTimes(1)
    expect(mockSetSelection).not.toHaveBeenCalled()
  })

  it('T3: ignores selection outside the container', async () => {
    const useNativeTextSelection = await loadHook()

    const ref = { current: container }
    renderHook(() => useNativeTextSelection({ containerRef: ref, sourceMode: 'code' }))

    // Create selection in a different container
    const otherContainer = document.createElement('div')
    document.body.appendChild(otherContainer)
    const { range } = createMockRange(otherContainer, 'outside text')
    mockWindowSelection(range, 'outside text')

    act(() => {
      document.dispatchEvent(new Event('selectionchange'))
    })
    act(() => {
      vi.advanceTimersByTime(250)
    })

    // Should NOT call setSelection because selection is outside our container
    expect(mockSetSelection).not.toHaveBeenCalled()
    expect(mockClearSelection).not.toHaveBeenCalled()
  })

  it('T4: debounces rapid selectionchange events (200ms)', async () => {
    const useNativeTextSelection = await loadHook()

    const ref = { current: container }
    renderHook(() => useNativeTextSelection({ containerRef: ref, sourceMode: 'code' }))

    const { range } = createMockRange(container, 'debounce test')
    mockWindowSelection(range, 'debounce test')

    // Fire 5 rapid events
    act(() => {
      for (let i = 0; i < 5; i++) {
        document.dispatchEvent(new Event('selectionchange'))
      }
    })

    // Advance only 100ms (not enough for debounce)
    act(() => {
      vi.advanceTimersByTime(100)
    })
    expect(mockSetSelection).not.toHaveBeenCalled()

    // Advance remaining 150ms (past the 200ms threshold)
    act(() => {
      vi.advanceTimersByTime(150)
    })

    // Should only be called once despite 5 events
    expect(mockSetSelection).toHaveBeenCalledTimes(1)
  })

  it('T5: does nothing when enabled=false', async () => {
    const useNativeTextSelection = await loadHook()

    const ref = { current: container }
    renderHook(() =>
      useNativeTextSelection({ containerRef: ref, sourceMode: 'code', enabled: false })
    )

    const { range } = createMockRange(container, 'disabled test')
    mockWindowSelection(range, 'disabled test')

    act(() => {
      document.dispatchEvent(new Event('selectionchange'))
    })
    act(() => {
      vi.advanceTimersByTime(250)
    })

    expect(mockSetSelection).not.toHaveBeenCalled()
    expect(mockClearSelection).not.toHaveBeenCalled()
  })

  it('T6: cleans up event listener on unmount', async () => {
    const useNativeTextSelection = await loadHook()

    const removeSpy = vi.spyOn(document, 'removeEventListener')

    const ref = { current: container }
    const { unmount } = renderHook(() =>
      useNativeTextSelection({ containerRef: ref, sourceMode: 'code' })
    )

    unmount()

    expect(removeSpy).toHaveBeenCalledWith(
      'selectionchange',
      expect.any(Function)
    )
  })

  it('T7: reports correct sourceMode for pdf', async () => {
    const useNativeTextSelection = await loadHook()

    const ref = { current: container }
    renderHook(() => useNativeTextSelection({ containerRef: ref, sourceMode: 'pdf' }))

    const { range } = createMockRange(container, 'pdf text')
    mockWindowSelection(range, 'pdf text')

    act(() => {
      document.dispatchEvent(new Event('selectionchange'))
    })
    act(() => {
      vi.advanceTimersByTime(250)
    })

    expect(mockSetSelection).toHaveBeenCalledTimes(1)
    expect(mockSetSelection.mock.calls[0][0].sourceMode).toBe('pdf')
  })

  it('T8: clears selection when selected text is whitespace-only', async () => {
    const useNativeTextSelection = await loadHook()

    const ref = { current: container }
    renderHook(() => useNativeTextSelection({ containerRef: ref, sourceMode: 'code' }))

    const { range } = createMockRange(container, '   \n  ')
    mockWindowSelection(range, '   \n  ')

    act(() => {
      document.dispatchEvent(new Event('selectionchange'))
    })
    act(() => {
      vi.advanceTimersByTime(250)
    })

    expect(mockClearSelection).toHaveBeenCalledTimes(1)
    expect(mockSetSelection).not.toHaveBeenCalled()
  })
})
