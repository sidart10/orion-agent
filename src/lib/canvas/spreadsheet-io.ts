/**
 * @module spreadsheet-io
 * @description Handles parsing and serialization of spreadsheet files (CSV, TSV, XLSX)
 * using ExcelJS for binary formats and manual parsing for text-based formats.
 * Provides WorkbookData abstraction for in-memory spreadsheet representation.
 *
 * Responsibilities:
 * - Parse XLSX files using ExcelJS with cell count limits (1M cells max)
 * - Parse CSV/TSV files with configurable separators and CSV injection protection
 * - Serialize WorkbookData back to disk in original or new format
 * - Extract formulas, headers, and row data into normalized structure
 * - Convert spreadsheets to JSON for MCP tool responses
 *
 * Used by: canvasStore (WorkbookData type), sheet-operations.ts, canvas/index.ts
 *
 * Note: .xls (legacy BIFF) and .ods (OpenDocument) are not supported.
 */

import ExcelJS from 'exceljs'
import {
  readFile,
  writeFile,
  readTextFile,
  writeTextFile,
} from '@tauri-apps/plugin-fs'
import { getExtension } from './file-router'

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface SheetData {
  name: string
  headers: string[]
  rows: Record<string, unknown>[]
  formulae: Record<string, string>
}

export interface WorkbookData {
  sheets: SheetData[]
  activeSheet: number
  fileName: string
  format: 'csv' | 'tsv' | 'xlsx'
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const MAX_FILE_SIZE = 10 * 1024 * 1024 // 10 MB
const MAX_CELL_COUNT = 1_000_000
const TEXT_FORMATS = new Set(['csv', 'tsv'])
const UNSUPPORTED_FORMATS = new Set(['xls', 'ods'])
const CSV_INJECTION_CHARS = ['=', '+', '-', '@', '\t', '\r']

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Extract the file name from an absolute path. */
function baseName(absolutePath: string): string {
  const parts = absolutePath.replace(/\\/g, '/').split('/')
  return parts[parts.length - 1]
}

/**
 * Count total cells across all worksheets in an ExcelJS workbook.
 */
function countCells(wb: ExcelJS.Workbook): number {
  let total = 0
  wb.eachSheet((ws) => {
    const rowCount = ws.rowCount
    const colCount = ws.columnCount
    total += rowCount * colCount
  })
  return total
}

/**
 * Extract formulae from an ExcelJS worksheet.
 */
function extractFormulae(ws: ExcelJS.Worksheet): Record<string, string> {
  const formulae: Record<string, string> = {}
  ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
      const cellValue = cell.value
      if (cellValue && typeof cellValue === 'object' && 'formula' in cellValue) {
        const addr = `${columnLetter(colNumber)}${rowNumber}`
        formulae[addr] = (cellValue as ExcelJS.CellFormulaValue).formula
      }
    })
  })
  return formulae
}

/** Convert a 1-based column number to a letter (1→A, 2→B, ..., 27→AA). */
function columnLetter(col: number): string {
  let result = ''
  let n = col
  while (n > 0) {
    n--
    result = String.fromCharCode(65 + (n % 26)) + result
    n = Math.floor(n / 26)
  }
  return result
}

/**
 * Parse a single ExcelJS worksheet into SheetData.
 */
function parseSheet(ws: ExcelJS.Worksheet, name: string): SheetData {
  if (ws.rowCount === 0) {
    return { name, headers: [], rows: [], formulae: {} }
  }

  // Extract headers from row 1
  const headerRow = ws.getRow(1)
  const headers: string[] = []
  headerRow.eachCell({ includeEmpty: true }, (cell, colNumber) => {
    // Pad with empty strings for gaps
    while (headers.length < colNumber - 1) headers.push('')
    headers.push(cellToString(cell))
  })

  // If no headers found, return empty
  if (headers.length === 0) {
    return { name, headers: [], rows: [], formulae: {} }
  }

  // Extract rows (starting from row 2)
  const rows: Record<string, unknown>[] = []
  for (let r = 2; r <= ws.rowCount; r++) {
    const row = ws.getRow(r)
    // Skip completely empty rows
    if (row.cellCount === 0) continue
    const record: Record<string, unknown> = {}
    for (let c = 0; c < headers.length; c++) {
      const cell = row.getCell(c + 1)
      record[headers[c]] = cellToString(cell)
    }
    rows.push(record)
  }

  const formulae = extractFormulae(ws)
  return { name, headers, rows, formulae }
}

/**
 * Convert an ExcelJS cell to a string value (equivalent to raw: false).
 */
function cellToString(cell: ExcelJS.Cell): string {
  const val = cell.value
  if (val === null || val === undefined) return ''
  if (typeof val === 'object') {
    // Formula cell
    if ('formula' in val) {
      const fv = val as ExcelJS.CellFormulaValue
      return fv.result !== undefined ? String(fv.result) : ''
    }
    // Rich text
    if ('richText' in val) {
      return (val as ExcelJS.CellRichTextValue).richText
        .map((rt) => rt.text)
        .join('')
    }
    // Error
    if ('error' in val) return String((val as ExcelJS.CellErrorValue).error)
    // Date
    if (val instanceof Date) return val.toISOString()
    return String(val)
  }
  return String(val)
}

/**
 * Determine if a value is a legitimate negative number.
 */
function isNegativeNumber(val: unknown): boolean {
  if (typeof val === 'number' && val < 0) return true
  if (typeof val === 'string') {
    const trimmed = val.trim()
    if (trimmed.startsWith('-') && !isNaN(Number(trimmed)) && trimmed.length > 1) {
      return true
    }
  }
  return false
}

/**
 * Sanitize a cell value for CSV/TSV export to prevent CSV injection.
 * Prefixes dangerous characters with a single quote.
 * Preserves legitimate negative numbers.
 */
function sanitizeCellValue(val: unknown): string {
  if (val === null || val === undefined) return ''
  if (typeof val === 'number') return String(val)
  if (typeof val === 'boolean') return String(val)

  const str = String(val)
  if (str.length === 0) return str

  if (isNegativeNumber(val)) return str

  const firstChar = str[0]
  if (CSV_INJECTION_CHARS.includes(firstChar)) {
    return "'" + str
  }
  return str
}

/**
 * Build an ExcelJS workbook from WorkbookData, preserving formulae.
 */
function buildWorkbook(data: WorkbookData): ExcelJS.Workbook {
  const wb = new ExcelJS.Workbook()
  for (const sheet of data.sheets) {
    const ws = wb.addWorksheet(sheet.name)

    // Add header row
    ws.addRow(sheet.headers)

    // Add data rows
    for (const row of sheet.rows) {
      const rowArr = sheet.headers.map((h) => row[h] ?? '')
      ws.addRow(rowArr)
    }

    // Apply formulae
    if (sheet.formulae) {
      for (const [cellAddr, formula] of Object.entries(sheet.formulae)) {
        const cell = ws.getCell(cellAddr)
        cell.value = { formula } as ExcelJS.CellFormulaValue
      }
    }
  }
  return wb
}

/**
 * Generate text content (CSV or TSV) from WorkbookData with sanitization.
 */
function generateTextContent(data: WorkbookData, separator: string): string {
  const sheet = data.sheets[0]
  if (!sheet) return ''

  const lines: string[] = []
  lines.push(sheet.headers.map((h) => sanitizeCellValue(h)).join(separator))

  for (const row of sheet.rows) {
    const cells = sheet.headers.map((h) => sanitizeCellValue(row[h]))
    lines.push(cells.join(separator))
  }

  return lines.join('\n')
}

/**
 * Parse a CSV/TSV text string into SheetData.
 */
function parseTextToSheet(text: string, separator: string): SheetData {
  const lines = text.split(/\r?\n/).filter((l) => l.length > 0)
  if (lines.length === 0) {
    return { name: 'Sheet1', headers: [], rows: [], formulae: {} }
  }

  const headers = lines[0].split(separator)
  const rows: Record<string, unknown>[] = []

  for (let i = 1; i < lines.length; i++) {
    const cells = lines[i].split(separator)
    const record: Record<string, unknown> = {}
    for (let c = 0; c < headers.length; c++) {
      record[headers[c]] = cells[c] ?? ''
    }
    rows.push(record)
  }

  return { name: 'Sheet1', headers, rows, formulae: {} }
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Parse a spreadsheet file from disk into WorkbookData.
 */
export async function parseSpreadsheet(absolutePath: string): Promise<WorkbookData> {
  const fileName = baseName(absolutePath)
  const ext = getExtension(fileName)

  // Reject unsupported formats
  if (UNSUPPORTED_FORMATS.has(ext)) {
    throw new Error(
      `Unsupported format: .${ext}. Please convert .xls/.ods files to .xlsx format.`,
    )
  }

  const format = ext as WorkbookData['format']
  const isText = TEXT_FORMATS.has(ext)

  if (isText) {
    const text = await readTextFile(absolutePath)
    if (text.length > MAX_FILE_SIZE) {
      throw new Error(`File exceeds 10 MB size limit (${text.length} bytes)`)
    }
    const separator = ext === 'tsv' ? '\t' : ','
    const sheet = parseTextToSheet(text, separator)

    return {
      sheets: [sheet],
      activeSheet: 0,
      fileName,
      format,
    }
  }

  // XLSX binary format
  const buf = await readFile(absolutePath)
  if (buf.byteLength > MAX_FILE_SIZE) {
    throw new Error(`File exceeds 10 MB size limit (${buf.byteLength} bytes)`)
  }

  const wb = new ExcelJS.Workbook()
  // ExcelJS declares `Buffer extends ArrayBuffer` — pass the underlying ArrayBuffer
  await wb.xlsx.load(buf.buffer as Parameters<typeof wb.xlsx.load>[0])

  const cellCount = countCells(wb)
  if (cellCount > MAX_CELL_COUNT) {
    throw new Error(
      `Spreadsheet exceeds 1,000,000 cell limit (${cellCount.toLocaleString()} cells)`,
    )
  }

  const sheets: SheetData[] = []
  wb.eachSheet((ws, _id) => {
    sheets.push(parseSheet(ws, ws.name))
  })

  return {
    sheets,
    activeSheet: 0,
    fileName,
    format,
  }
}

/**
 * Write WorkbookData to a spreadsheet file on disk.
 */
export async function writeSpreadsheet(
  absolutePath: string,
  data: WorkbookData,
): Promise<void> {
  const ext = getExtension(baseName(absolutePath))

  // Reject unsupported formats
  if (UNSUPPORTED_FORMATS.has(ext)) {
    throw new Error(
      `Unsupported format: .${ext}. Please convert to .xlsx format.`,
    )
  }

  const isText = TEXT_FORMATS.has(ext)

  if (isText) {
    const separator = ext === 'tsv' ? '\t' : ','
    const content = generateTextContent(data, separator)
    await writeTextFile(absolutePath, content)
  } else {
    const wb = buildWorkbook(data)
    const arrayBuffer = await wb.xlsx.writeBuffer()
    await writeFile(absolutePath, new Uint8Array(arrayBuffer))
  }
}

/**
 * Convert WorkbookData to a plain serializable JSON object.
 */
export function workbookToJson(data: WorkbookData): Record<string, unknown> {
  return {
    fileName: data.fileName,
    format: data.format,
    activeSheet: data.activeSheet,
    sheetCount: data.sheets.length,
    sheets: data.sheets.map((sheet) => ({
      name: sheet.name,
      headers: sheet.headers,
      rowCount: sheet.rows.length,
      rows: sheet.rows,
      formulae: sheet.formulae,
    })),
  }
}
