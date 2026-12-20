/**
 * @module sheet-operations
 * @description Pure functions for spreadsheet data manipulation operations on WorkbookData.
 * Provides MCP tool implementations for querying, filtering, and modifying spreadsheet cells
 * without side effects (all operations return new WorkbookData).
 *
 * Responsibilities:
 * - Get data with range, column, and row filtering (sheetGetData)
 * - Set individual cell values with A1 notation parsing (sheetSetCell)
 * - Add rows with header-based field mapping (sheetAddRow)
 * - Delete rows by index or filter criteria (sheetDeleteRows)
 * - Query rows with column-value filters (sheetQuery)
 * - Sanitize data for MCP JSON responses (remove undefined values)
 *
 * Used by: useCanvasToolInterceptor (MCP tool handlers)
 */

import type { WorkbookData, SheetData } from './spreadsheet-io'

// ── Parameter Types ──────────────────────────────────────────────────

export interface SheetGetDataParams {
  sheetName?: string
  range?: string
  columns?: string[]
  limit?: number
  offset?: number
}

export interface SheetSetCellParams {
  cell: string
  value: string
  sheetName?: string
}

export interface SheetAddRowParams {
  data: Record<string, string>
  sheetName?: string
}

export interface SheetDeleteRowsParams {
  indices?: number[]
  filter?: { column: string; value: string }
  confirm?: boolean
  sheetName?: string
}

export interface SheetDeleteResult {
  data: WorkbookData
  deletedCount: number
  snapshot: Record<string, unknown>[]
}

export interface SheetQueryParams {
  conditions: Array<{
    column: string
    operator: 'eq' | 'ne' | 'gt' | 'lt' | 'gte' | 'lte' | 'contains' | 'startsWith' | 'endsWith'
    value: string
  }>
  columns?: string[]
  sortBy?: string
  sortOrder?: 'asc' | 'desc'
  limit?: number
  sheetName?: string
}

// ── Helpers (private) ────────────────────────────────────────────────

/** Convert column letter(s) to 0-based index: A=0, B=1, ..., Z=25, AA=26 */
function colLetterToIndex(col: string): number {
  let index = 0
  const upper = col.toUpperCase()
  for (let i = 0; i < upper.length; i++) {
    index = index * 26 + (upper.charCodeAt(i) - 64)
  }
  return index - 1
}

/** Parse A1-style cell reference into column letter, column index, and 1-based row number */
function parseA1(cell: string): { colLetter: string; colIndex: number; rowNum: number } {
  const match = cell.match(/^([A-Za-z]+)(\d+)$/)
  if (!match) throw new Error(`Invalid cell reference: ${cell}`)
  const colLetter = match[1].toUpperCase()
  const colIndex = colLetterToIndex(colLetter)
  const rowNum = parseInt(match[2], 10)
  return { colLetter, colIndex, rowNum }
}

/** Find sheet by name or fall back to activeSheet */
function resolveSheet(data: WorkbookData, sheetName?: string): { sheet: SheetData; sheetIndex: number } {
  if (sheetName) {
    const idx = data.sheets.findIndex((s) => s.name === sheetName)
    if (idx === -1) throw new Error(`Sheet not found: ${sheetName}`)
    return { sheet: data.sheets[idx], sheetIndex: idx }
  }
  return { sheet: data.sheets[data.activeSheet], sheetIndex: data.activeSheet }
}

/** Deep-clone a WorkbookData to ensure immutability */
function cloneWorkbook(data: WorkbookData): WorkbookData {
  return structuredClone(data)
}

// ── Operations ───────────────────────────────────────────────────────

export function sheetGetData(data: WorkbookData, params: SheetGetDataParams): Record<string, unknown>[] {
  const { sheet } = resolveSheet(data, params.sheetName)
  const limit = params.limit ?? 100
  const offset = params.offset ?? 0

  let rows = sheet.rows.slice(offset, offset + limit)

  if (params.columns && params.columns.length > 0) {
    const cols = params.columns
    rows = rows.map((row) => {
      const filtered: Record<string, unknown> = {}
      for (const col of cols) {
        if (col in row) {
          filtered[col] = row[col]
        }
      }
      return filtered
    })
  }

  return sanitizeForMcpResponse(rows)
}

export function sheetSetCell(data: WorkbookData, params: SheetSetCellParams): WorkbookData {
  const clone = cloneWorkbook(data)
  const { sheet } = resolveSheet(clone, params.sheetName)
  const { colLetter, colIndex, rowNum } = parseA1(params.cell)

  const headerName = sheet.headers[colIndex]
  if (!headerName) throw new Error(`Column ${colLetter} out of range`)

  const rowIndex = rowNum - 1
  while (sheet.rows.length <= rowIndex) {
    const emptyRow: Record<string, unknown> = {}
    for (const h of sheet.headers) {
      emptyRow[h] = ''
    }
    sheet.rows.push(emptyRow)
  }

  sheet.rows[rowIndex][headerName] = params.value

  const cellRef = `${colLetter}${rowNum}`
  if (params.value.startsWith('=')) {
    sheet.formulae[cellRef] = params.value
  } else {
    delete sheet.formulae[cellRef]
  }

  return clone
}

export function sheetAddRow(data: WorkbookData, params: SheetAddRowParams): WorkbookData {
  const clone = cloneWorkbook(data)
  const { sheet } = resolveSheet(clone, params.sheetName)

  sheet.rows.push({ ...params.data })

  return clone
}

export function sheetDeleteRows(data: WorkbookData, params: SheetDeleteRowsParams): SheetDeleteResult {
  const clone = cloneWorkbook(data)
  const { sheet } = resolveSheet(clone, params.sheetName)

  const originalRows = sheet.rows
  let indicesToDelete: Set<number>

  if (params.indices) {
    indicesToDelete = new Set(params.indices)
  } else if (params.filter) {
    indicesToDelete = new Set<number>()
    for (let i = 0; i < originalRows.length; i++) {
      if (String(originalRows[i][params.filter.column]) === params.filter.value) {
        indicesToDelete.add(i)
      }
    }
  } else {
    indicesToDelete = new Set<number>()
  }

  const deletedCount = indicesToDelete.size

  if (deletedCount > originalRows.length * 0.5 && !params.confirm) {
    throw new Error(
      `Deletion of ${deletedCount}/${originalRows.length} rows exceeds 50%. ` +
        `Pass confirm: true to proceed.`
    )
  }

  const snapshot: Record<string, unknown>[] = []
  for (const idx of indicesToDelete) {
    if (idx >= 0 && idx < originalRows.length) {
      snapshot.push({ ...originalRows[idx] })
    }
  }

  sheet.rows = originalRows.filter((_, i) => !indicesToDelete.has(i))

  return { data: clone, deletedCount, snapshot }
}

export function sheetQuery(data: WorkbookData, params: SheetQueryParams): Record<string, unknown>[] {
  const { sheet } = resolveSheet(data, params.sheetName)
  const limit = params.limit ?? 100

  let rows = sheet.rows.filter((row) => {
    return params.conditions.every((cond) => {
      const cellValue = String(row[cond.column] ?? '')
      const condValue = cond.value

      switch (cond.operator) {
        case 'eq':
          return cellValue === condValue
        case 'ne':
          return cellValue !== condValue
        case 'gt':
          return Number(cellValue) > Number(condValue)
        case 'lt':
          return Number(cellValue) < Number(condValue)
        case 'gte':
          return Number(cellValue) >= Number(condValue)
        case 'lte':
          return Number(cellValue) <= Number(condValue)
        case 'contains':
          return cellValue.includes(condValue)
        case 'startsWith':
          return cellValue.startsWith(condValue)
        case 'endsWith':
          return cellValue.endsWith(condValue)
        default:
          return false
      }
    })
  })

  if (params.sortBy) {
    const col = params.sortBy
    const order = params.sortOrder ?? 'asc'
    rows = [...rows].sort((a, b) => {
      const aVal = String(a[col] ?? '')
      const bVal = String(b[col] ?? '')
      const aNum = Number(aVal)
      const bNum = Number(bVal)

      let cmp: number
      if (!isNaN(aNum) && !isNaN(bNum) && aVal !== '' && bVal !== '') {
        cmp = aNum - bNum
      } else {
        cmp = aVal.localeCompare(bVal)
      }

      return order === 'desc' ? -cmp : cmp
    })
  }

  if (params.columns && params.columns.length > 0) {
    const cols = params.columns
    rows = rows.map((row) => {
      const projected: Record<string, unknown> = {}
      for (const c of cols) {
        if (c in row) {
          projected[c] = row[c]
        }
      }
      return projected
    })
  }

  rows = rows.slice(0, limit)

  return sanitizeForMcpResponse(rows)
}

// ── Sanitization ─────────────────────────────────────────────────────

const MAX_CELL_LENGTH = 500

export function sanitizeForMcpResponse(rows: Record<string, unknown>[]): Record<string, unknown>[] {
  return rows.map((row) => {
    const sanitized: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(row)) {
      if (typeof value === 'string' && value.length > MAX_CELL_LENGTH) {
        sanitized[key] = value.slice(0, MAX_CELL_LENGTH) + '...'
      } else {
        sanitized[key] = value
      }
    }
    return sanitized
  })
}
