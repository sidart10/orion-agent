/**
 * useSpreadsheetSelection Tests
 *
 * TDD RED Phase: Tests for the spreadsheet cell range selection hook.
 * This hook manages click-drag cell selection in SpreadsheetViewer
 * and emits SpreadsheetSelection events to canvasStore.
 *
 * Test Cases:
 * T1: colToLetter converts 0->A, 25->Z, 26->AA
 * T2: formatRangeLabel produces "A1" for single cell, "A1:C5" for range
 * T3: Single cell click selects that cell
 * T4: isCellSelected returns true for cells in range
 * T5: isCellSelected returns false for cells outside range
 * T6: Click-drag extends selection range
 * T7: Shift+click extends from original start
 * T8: emitSelection generates correct TSV text
 * T9: emitSelection generates correct row objects
 * T10: handleMouseUp emits selection to store
 * T11: clearCellSelection resets all state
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

// ── Test Data ──────────────────────────────────────────────────────

const TEST_HEADERS = ['Name', 'Age', 'City']
const TEST_ROWS = [
  { Name: 'Alice', Age: '30', City: 'NYC' },
  { Name: 'Bob', Age: '25', City: 'LA' },
  { Name: 'Carol', Age: '35', City: 'SF' },
  { Name: 'Dave', Age: '28', City: 'CHI' },
]

function createMockContainer() {
  const el = document.createElement('div')
  document.body.appendChild(el)

  // Add mock cells with data attributes
  for (let r = 0; r < TEST_ROWS.length; r++) {
    for (let c = 0; c < TEST_HEADERS.length; c++) {
      const cell = document.createElement('td')
      cell.setAttribute('data-row', String(r))
      cell.setAttribute('data-col', String(c))
      cell.textContent = String(TEST_ROWS[r][TEST_HEADERS[c] as keyof typeof TEST_ROWS[0]])
      el.appendChild(cell)

      // Mock cell getBoundingClientRect
      vi.spyOn(cell, 'getBoundingClientRect').mockReturnValue({
        x: 100 + c * 100,
        y: 50 + r * 30,
        width: 100,
        height: 30,
        top: 50 + r * 30,
        left: 100 + c * 100,
        right: 200 + c * 100,
        bottom: 80 + r * 30,
        toJSON: () => ({}),
      })
    }
  }

  // Mock container getBoundingClientRect
  vi.spyOn(el, 'getBoundingClientRect').mockReturnValue({
    x: 50,
    y: 20,
    width: 400,
    height: 200,
    top: 20,
    left: 50,
    right: 450,
    bottom: 220,
    toJSON: () => ({}),
  })

  return el
}

// ── Tests ──────────────────────────────────────────────────────────

describe('useSpreadsheetSelection', () => {
  let container: HTMLElement

  beforeEach(() => {
    container = createMockContainer()
    mockSetSelection.mockClear()
    mockClearSelection.mockClear()
  })

  afterEach(() => {
    cleanup()
    document.body.innerHTML = ''
    vi.restoreAllMocks()
  })

  async function loadHook() {
    const mod = await import('@/hooks/useSpreadsheetSelection')
    return mod
  }

  // ── Unit Tests for Utility Functions ─────────────────────────────

  describe('colToLetter', () => {
    it('T1: converts column indices to letters correctly', async () => {
      const { colToLetter } = await loadHook()

      expect(colToLetter(0)).toBe('A')
      expect(colToLetter(1)).toBe('B')
      expect(colToLetter(25)).toBe('Z')
      expect(colToLetter(26)).toBe('AA')
      expect(colToLetter(27)).toBe('AB')
      expect(colToLetter(51)).toBe('AZ')
      expect(colToLetter(52)).toBe('BA')
    })
  })

  describe('formatRangeLabel', () => {
    it('T2a: produces "A1" for single cell at (0,0)', async () => {
      const { formatRangeLabel } = await loadHook()

      expect(formatRangeLabel({ start: { row: 0, col: 0 }, end: { row: 0, col: 0 } }))
        .toBe('A1')
    })

    it('T2b: produces "A1:C5" for a range', async () => {
      const { formatRangeLabel } = await loadHook()

      expect(formatRangeLabel({ start: { row: 0, col: 0 }, end: { row: 4, col: 2 } }))
        .toBe('A1:C5')
    })

    it('T2c: produces "B2:D4" for offset range', async () => {
      const { formatRangeLabel } = await loadHook()

      expect(formatRangeLabel({ start: { row: 1, col: 1 }, end: { row: 3, col: 3 } }))
        .toBe('B2:D4')
    })
  })

  // ── Hook Integration Tests ───────────────────────────────────────

  describe('useSpreadsheetSelection hook', () => {
    it('T3: single cell click selects that cell', async () => {
      const { useSpreadsheetSelection } = await loadHook()

      const ref = { current: container }
      const { result } = renderHook(() =>
        useSpreadsheetSelection({ headers: TEST_HEADERS, rows: TEST_ROWS, containerRef: ref })
      )

      // Simulate mousedown on cell (1, 1) = "Bob's Age"
      act(() => {
        result.current.handleCellMouseDown(1, 1, {
          preventDefault: vi.fn(),
          shiftKey: false,
        } as unknown as React.MouseEvent)
      })

      // Then mouse up to finalize
      act(() => {
        result.current.handleMouseUp()
      })

      expect(mockSetSelection).toHaveBeenCalledTimes(1)
      const [sel] = mockSetSelection.mock.calls[0]
      expect(sel.type).toBe('spreadsheet')
      expect(sel.rangeLabel).toBe('B2')
      expect(sel.headers).toEqual(['Age'])
      expect(sel.rows).toEqual([{ Age: '25' }])
    })

    it('T4: isCellSelected returns true for cells in range', async () => {
      const { useSpreadsheetSelection } = await loadHook()

      const ref = { current: container }
      const { result } = renderHook(() =>
        useSpreadsheetSelection({ headers: TEST_HEADERS, rows: TEST_ROWS, containerRef: ref })
      )

      // Select range (0,0) to (1,1)
      act(() => {
        result.current.handleCellMouseDown(0, 0, {
          preventDefault: vi.fn(),
          shiftKey: false,
        } as unknown as React.MouseEvent)
      })
      act(() => {
        result.current.handleCellMouseEnter(1, 1)
      })

      expect(result.current.isCellSelected(0, 0)).toBe(true)
      expect(result.current.isCellSelected(0, 1)).toBe(true)
      expect(result.current.isCellSelected(1, 0)).toBe(true)
      expect(result.current.isCellSelected(1, 1)).toBe(true)
    })

    it('T5: isCellSelected returns false for cells outside range', async () => {
      const { useSpreadsheetSelection } = await loadHook()

      const ref = { current: container }
      const { result } = renderHook(() =>
        useSpreadsheetSelection({ headers: TEST_HEADERS, rows: TEST_ROWS, containerRef: ref })
      )

      // Select single cell (0,0)
      act(() => {
        result.current.handleCellMouseDown(0, 0, {
          preventDefault: vi.fn(),
          shiftKey: false,
        } as unknown as React.MouseEvent)
      })

      expect(result.current.isCellSelected(0, 0)).toBe(true)
      expect(result.current.isCellSelected(1, 0)).toBe(false)
      expect(result.current.isCellSelected(0, 1)).toBe(false)
      expect(result.current.isCellSelected(2, 2)).toBe(false)
    })

    it('T6: click-drag extends selection range', async () => {
      const { useSpreadsheetSelection } = await loadHook()

      const ref = { current: container }
      const { result } = renderHook(() =>
        useSpreadsheetSelection({ headers: TEST_HEADERS, rows: TEST_ROWS, containerRef: ref })
      )

      // Mousedown at (0,0)
      act(() => {
        result.current.handleCellMouseDown(0, 0, {
          preventDefault: vi.fn(),
          shiftKey: false,
        } as unknown as React.MouseEvent)
      })

      // Drag to (2,2)
      act(() => {
        result.current.handleCellMouseEnter(2, 2)
      })

      // All cells in the 3x3 range should be selected
      expect(result.current.isCellSelected(0, 0)).toBe(true)
      expect(result.current.isCellSelected(1, 1)).toBe(true)
      expect(result.current.isCellSelected(2, 2)).toBe(true)
      // But not (3,0)
      expect(result.current.isCellSelected(3, 0)).toBe(false)
    })

    it('T7: Shift+click extends from original start', async () => {
      const { useSpreadsheetSelection } = await loadHook()

      const ref = { current: container }
      const { result } = renderHook(() =>
        useSpreadsheetSelection({ headers: TEST_HEADERS, rows: TEST_ROWS, containerRef: ref })
      )

      // First click at (0,0)
      act(() => {
        result.current.handleCellMouseDown(0, 0, {
          preventDefault: vi.fn(),
          shiftKey: false,
        } as unknown as React.MouseEvent)
      })
      act(() => {
        result.current.handleMouseUp()
      })

      // Shift+click at (2,2)
      act(() => {
        result.current.handleCellMouseDown(2, 2, {
          preventDefault: vi.fn(),
          shiftKey: true,
        } as unknown as React.MouseEvent)
      })

      // Range should be (0,0) to (2,2)
      expect(result.current.isCellSelected(0, 0)).toBe(true)
      expect(result.current.isCellSelected(1, 1)).toBe(true)
      expect(result.current.isCellSelected(2, 2)).toBe(true)
    })

    it('T8: emitSelection generates correct TSV text', async () => {
      const { useSpreadsheetSelection } = await loadHook()

      const ref = { current: container }
      const { result } = renderHook(() =>
        useSpreadsheetSelection({ headers: TEST_HEADERS, rows: TEST_ROWS, containerRef: ref })
      )

      // Select range (0,0) to (1,2) = first two rows, all columns
      act(() => {
        result.current.handleCellMouseDown(0, 0, {
          preventDefault: vi.fn(),
          shiftKey: false,
        } as unknown as React.MouseEvent)
      })
      act(() => {
        result.current.handleCellMouseEnter(1, 2)
      })
      act(() => {
        result.current.handleMouseUp()
      })

      expect(mockSetSelection).toHaveBeenCalledTimes(1)
      const [sel] = mockSetSelection.mock.calls[0]
      expect(sel.type).toBe('spreadsheet')
      expect(sel.text).toBe('Name\tAge\tCity\nAlice\t30\tNYC\nBob\t25\tLA')
    })

    it('T9: emitSelection generates correct row objects', async () => {
      const { useSpreadsheetSelection } = await loadHook()

      const ref = { current: container }
      const { result } = renderHook(() =>
        useSpreadsheetSelection({ headers: TEST_HEADERS, rows: TEST_ROWS, containerRef: ref })
      )

      // Select single cell (0,0) = Name: Alice
      act(() => {
        result.current.handleCellMouseDown(0, 0, {
          preventDefault: vi.fn(),
          shiftKey: false,
        } as unknown as React.MouseEvent)
      })
      act(() => {
        result.current.handleMouseUp()
      })

      expect(mockSetSelection).toHaveBeenCalledTimes(1)
      const [sel] = mockSetSelection.mock.calls[0]
      expect(sel.rows).toEqual([{ Name: 'Alice' }])
      expect(sel.headers).toEqual(['Name'])
    })

    it('T10: handleMouseUp emits selection to store with rect', async () => {
      const { useSpreadsheetSelection } = await loadHook()

      const ref = { current: container }
      const { result } = renderHook(() =>
        useSpreadsheetSelection({ headers: TEST_HEADERS, rows: TEST_ROWS, containerRef: ref })
      )

      // Select cell (0,0)
      act(() => {
        result.current.handleCellMouseDown(0, 0, {
          preventDefault: vi.fn(),
          shiftKey: false,
        } as unknown as React.MouseEvent)
      })
      act(() => {
        result.current.handleMouseUp()
      })

      expect(mockSetSelection).toHaveBeenCalledTimes(1)
      const [, rect] = mockSetSelection.mock.calls[0]
      // Cell (0,0): x=100, y=50, container: x=50, y=20
      // Relative: x=100-50=50, y=50-20=30
      expect(rect).toEqual({
        x: 50,
        y: 30,
        width: 100,
        height: 30,
      })
    })

    it('T11: clearCellSelection resets all state and clears store', async () => {
      const { useSpreadsheetSelection } = await loadHook()

      const ref = { current: container }
      const { result } = renderHook(() =>
        useSpreadsheetSelection({ headers: TEST_HEADERS, rows: TEST_ROWS, containerRef: ref })
      )

      // Select a cell first
      act(() => {
        result.current.handleCellMouseDown(0, 0, {
          preventDefault: vi.fn(),
          shiftKey: false,
        } as unknown as React.MouseEvent)
      })
      act(() => {
        result.current.handleMouseUp()
      })

      mockClearSelection.mockClear()

      // Now clear
      act(() => {
        result.current.clearCellSelection()
      })

      expect(result.current.isCellSelected(0, 0)).toBe(false)
      expect(mockClearSelection).toHaveBeenCalledTimes(1)
    })
  })
})
