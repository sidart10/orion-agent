/**
 * SpreadsheetViewer - Read-only spreadsheet table view
 * Renders CSV/TSV/XLSX files as clean HTML tables,
 * similar to how Claude.ai displays spreadsheet artifacts.
 * Lazy loaded via React.lazy() in CanvasPanel.
 */

'use client'

import { useState, useMemo, useRef } from 'react'
import { Search } from 'lucide-react'
import { cn } from '@/lib/utils'
import { useSpreadsheetSelection } from '@/hooks/useSpreadsheetSelection'
import type { WorkbookData } from '@/lib/canvas/spreadsheet-io'

interface SpreadsheetViewerProps {
  workbookData: WorkbookData
}

export default function SpreadsheetViewer({ workbookData }: SpreadsheetViewerProps) {
  const [activeSheetIndex, setActiveSheetIndex] = useState(workbookData.activeSheet)
  const [searchText, setSearchText] = useState('')

  const activeSheet = workbookData.sheets[activeSheetIndex]

  // Filter rows by search text (case-insensitive across all columns)
  const filteredRows = useMemo(() => {
    if (!activeSheet) return []
    if (!searchText.trim()) return activeSheet.rows

    const query = searchText.toLowerCase()
    return activeSheet.rows.filter((row) =>
      activeSheet.headers.some((h) => {
        const val = row[h]
        return val != null && String(val).toLowerCase().includes(query)
      })
    )
  }, [activeSheet, searchText])

  const tableContainerRef = useRef<HTMLDivElement>(null)
  const {
    isCellSelected,
    handleCellMouseDown,
    handleCellMouseEnter,
    handleMouseUp,
  } = useSpreadsheetSelection({
    headers: activeSheet?.headers ?? [],
    rows: filteredRows as Record<string, string | number | null>[],
    containerRef: tableContainerRef,
  })

  if (!activeSheet) {
    return (
      <div className="h-full flex items-center justify-center text-orion-fg-muted">
        <p className="text-sm">No sheet data</p>
      </div>
    )
  }

  const showSheetTabs = workbookData.sheets.length > 1
  const totalRows = activeSheet.rows.length
  const isFiltered = searchText.trim().length > 0

  return (
    <div className="h-full flex flex-col" data-testid="spreadsheet-viewer">
      {/* Toolbar */}
      <div className="flex items-center gap-3 px-3 py-2 border-b border-orion-border bg-orion-bg-secondary shrink-0">
        <div className="relative flex-1 max-w-xs">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-orion-fg-muted" />
          <input
            type="text"
            value={searchText}
            onChange={(e) => setSearchText(e.target.value)}
            placeholder="Search..."
            className="w-full pl-8 pr-3 py-1.5 text-xs bg-orion-surface border border-orion-border text-orion-fg placeholder:text-orion-fg-subtle focus:outline-hidden focus:border-orion-gold"
            data-testid="spreadsheet-search"
          />
        </div>
        <span className="text-xs text-orion-fg-muted ml-auto tabular-nums">
          {isFiltered
            ? `${filteredRows.length} of ${totalRows} rows`
            : `${totalRows} ${totalRows === 1 ? 'row' : 'rows'}`}
        </span>
      </div>

      {/* Table container */}
      <div ref={tableContainerRef} className="flex-1 overflow-auto bg-orion-surface" onMouseUp={handleMouseUp}>
        <table className="w-full border-collapse text-[13px] text-orion-fg">
          <thead className="sticky top-0 z-10">
            <tr>
              {/* Row number header */}
              <th className="w-12 min-w-[48px] px-2 py-2 text-right text-[11px] font-medium text-orion-fg-muted bg-orion-bg-tertiary border-b border-r border-orion-border" />
              {activeSheet.headers.map((header, colIdx) => (
                <th
                  key={colIdx}
                  className="px-3 py-2 text-left text-xs font-semibold text-orion-fg bg-orion-bg-tertiary border-b border-r border-orion-border whitespace-nowrap"
                >
                  {header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {filteredRows.map((row, rowIdx) => (
              <tr
                key={rowIdx}
                className={cn(
                  'border-b border-orion-border-subtle transition-colors',
                  rowIdx % 2 === 0 ? 'bg-orion-surface' : 'bg-orion-bg-secondary',
                  'hover:bg-orion-gold/5'
                )}
              >
                {/* Row number */}
                <td className="px-2 py-1.5 text-right text-[11px] tabular-nums text-orion-fg-subtle border-r border-orion-border-subtle bg-orion-bg-tertiary select-none">
                  {rowIdx + 1}
                </td>
                {activeSheet.headers.map((header, colIdx) => {
                  const value = row[header]
                  const display = value == null ? '' : String(value)
                  const isNumeric = typeof value === 'number' || (typeof value === 'string' && /^-?\d[\d,.]*%?$/.test(value.trim()))

                  return (
                    <td
                      key={colIdx}
                      data-row={rowIdx}
                      data-col={colIdx}
                      onMouseDown={(e) => handleCellMouseDown(rowIdx, colIdx, e)}
                      onMouseEnter={() => handleCellMouseEnter(rowIdx, colIdx)}
                      className={cn(
                        'px-3 py-1.5 border-r border-orion-border-subtle max-w-[300px] truncate',
                        isNumeric && 'text-right tabular-nums',
                        isCellSelected(rowIdx, colIdx) && 'bg-orion-gold/20'
                      )}
                      title={display.length > 40 ? display : undefined}
                    >
                      {display}
                    </td>
                  )
                })}
              </tr>
            ))}
            {filteredRows.length === 0 && (
              <tr>
                <td
                  colSpan={activeSheet.headers.length + 1}
                  className="px-4 py-8 text-center text-sm text-orion-fg-subtle"
                >
                  {isFiltered ? 'No rows match your search' : 'No data'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Sheet tabs */}
      {showSheetTabs && (
        <div
          className="h-9 flex items-center gap-0.5 px-2 border-t border-orion-border bg-orion-bg-tertiary shrink-0 overflow-x-auto"
          data-testid="sheet-tabs"
        >
          {workbookData.sheets.map((sheet, idx) => (
            <button
              key={sheet.name}
              type="button"
              onClick={() => {
                setActiveSheetIndex(idx)
                setSearchText('')
              }}
              className={cn(
                'px-3 py-1.5 text-xs border border-b-0 transition-colors',
                idx === activeSheetIndex
                  ? 'bg-orion-surface text-orion-fg font-medium border-orion-border'
                  : 'bg-transparent text-orion-fg-muted border-transparent hover:text-orion-fg hover:bg-orion-bg-secondary'
              )}
            >
              {sheet.name}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
