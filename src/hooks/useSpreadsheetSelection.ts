/**
 * useSpreadsheetSelection
 *
 * Manages cell range selection in the spreadsheet viewer.
 * Supports single-cell click, click-drag range, and Shift+click extend.
 * Emits SpreadsheetSelection events to canvasStore.
 */

import { useState, useCallback, useRef } from 'react'
import { useCanvasStore } from '@/stores/canvasStore'
import type { SpreadsheetSelection, SelectionRect } from '@/types/canvas-selection'

interface CellCoord {
  row: number
  col: number
}

interface CellRange {
  start: CellCoord
  end: CellCoord
}

interface UseSpreadsheetSelectionOptions {
  headers: string[]
  rows: Array<Record<string, string | number | null>>
  containerRef: React.RefObject<HTMLElement | null>
}

/** Convert column index to letter (0=A, 1=B, ..., 25=Z, 26=AA) */
export function colToLetter(col: number): string {
  let result = ''
  let c = col
  while (c >= 0) {
    result = String.fromCharCode((c % 26) + 65) + result
    c = Math.floor(c / 26) - 1
  }
  return result
}

/** Format a range label like "A1:C5" */
export function formatRangeLabel(range: CellRange): string {
  const startLabel = `${colToLetter(range.start.col)}${range.start.row + 1}`
  const endLabel = `${colToLetter(range.end.col)}${range.end.row + 1}`
  return startLabel === endLabel ? startLabel : `${startLabel}:${endLabel}`
}

export function useSpreadsheetSelection({ headers, rows, containerRef }: UseSpreadsheetSelectionOptions) {
  const [selectedRange, setSelectedRange] = useState<CellRange | null>(null)
  const [isDragging, setIsDragging] = useState(false)
  const dragStartRef = useRef<CellCoord | null>(null)

  /** Check if a cell is within the selected range */
  const isCellSelected = useCallback((row: number, col: number): boolean => {
    if (!selectedRange) return false
    const minRow = Math.min(selectedRange.start.row, selectedRange.end.row)
    const maxRow = Math.max(selectedRange.start.row, selectedRange.end.row)
    const minCol = Math.min(selectedRange.start.col, selectedRange.end.col)
    const maxCol = Math.max(selectedRange.start.col, selectedRange.end.col)
    return row >= minRow && row <= maxRow && col >= minCol && col <= maxCol
  }, [selectedRange])

  /** Build selection text (TSV) and emit to canvasStore */
  const emitSelection = useCallback((range: CellRange) => {
    const minRow = Math.min(range.start.row, range.end.row)
    const maxRow = Math.max(range.start.row, range.end.row)
    const minCol = Math.min(range.start.col, range.end.col)
    const maxCol = Math.max(range.start.col, range.end.col)

    const selectedHeaders = headers.slice(minCol, maxCol + 1)
    const selectedRows: Array<Record<string, string>> = []
    const textRows: string[] = [selectedHeaders.join('\t')]

    for (let r = minRow; r <= maxRow; r++) {
      const row = rows[r]
      if (!row) continue
      const rowObj: Record<string, string> = {}
      const cells: string[] = []
      for (const h of selectedHeaders) {
        const val = row[h] != null ? String(row[h]) : ''
        rowObj[h] = val
        cells.push(val)
      }
      selectedRows.push(rowObj)
      textRows.push(cells.join('\t'))
    }

    const selection: SpreadsheetSelection = {
      type: 'spreadsheet',
      rangeLabel: formatRangeLabel(range),
      text: textRows.join('\n'),
      rows: selectedRows,
      headers: selectedHeaders,
    }

    // Compute bounding rect from the selected cells in DOM
    const container = containerRef.current
    if (container) {
      const firstCell = container.querySelector(`[data-row="${minRow}"][data-col="${minCol}"]`)
      const lastCell = container.querySelector(`[data-row="${maxRow}"][data-col="${maxCol}"]`)
      if (firstCell && lastCell) {
        const firstRect = firstCell.getBoundingClientRect()
        const lastRect = lastCell.getBoundingClientRect()
        const containerRect = container.getBoundingClientRect()
        const rect: SelectionRect = {
          x: firstRect.x - containerRect.x,
          y: firstRect.y - containerRect.y,
          width: lastRect.right - firstRect.left,
          height: lastRect.bottom - firstRect.top,
        }
        useCanvasStore.getState().setSelection(selection, rect)
      }
    }
  }, [headers, rows, containerRef])

  const handleCellMouseDown = useCallback((row: number, col: number, e: React.MouseEvent) => {
    e.preventDefault()
    const coord = { row, col }

    if (e.shiftKey && selectedRange) {
      // Extend selection
      const newRange = { start: selectedRange.start, end: coord }
      setSelectedRange(newRange)
      emitSelection(newRange)
    } else {
      // Start new selection
      dragStartRef.current = coord
      setSelectedRange({ start: coord, end: coord })
      setIsDragging(true)
    }
  }, [selectedRange, emitSelection])

  const handleCellMouseEnter = useCallback((row: number, col: number) => {
    if (!isDragging || !dragStartRef.current) return
    const newRange = { start: dragStartRef.current, end: { row, col } }
    setSelectedRange(newRange)
  }, [isDragging])

  const handleMouseUp = useCallback(() => {
    if (isDragging && selectedRange) {
      emitSelection(selectedRange)
    }
    setIsDragging(false)
    dragStartRef.current = null
  }, [isDragging, selectedRange, emitSelection])

  const clearCellSelection = useCallback(() => {
    setSelectedRange(null)
    setIsDragging(false)
    dragStartRef.current = null
    useCanvasStore.getState().clearSelection()
  }, [])

  return {
    selectedRange,
    isCellSelected,
    handleCellMouseDown,
    handleCellMouseEnter,
    handleMouseUp,
    clearCellSelection,
  }
}
