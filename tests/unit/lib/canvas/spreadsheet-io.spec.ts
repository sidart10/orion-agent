/**
 * Spreadsheet I/O Tests
 * Story 2.3: Spreadsheet I/O Module
 *
 * Tests for parseSpreadsheet, writeSpreadsheet, and workbookToJson.
 * Uses ExcelJS for spreadsheet operations (replaced SheetJS CE).
 * Mocks only Tauri FS functions; ExcelJS runs natively in Node.
 */

import { describe, test, expect, vi, beforeEach } from 'vitest'
import ExcelJS from 'exceljs'

// ---------------------------------------------------------------------------
// Mock @tauri-apps/plugin-fs
// ---------------------------------------------------------------------------
vi.mock('@tauri-apps/plugin-fs', () => ({
  readFile: vi.fn(),
  writeFile: vi.fn(),
  readTextFile: vi.fn(),
  writeTextFile: vi.fn(),
}))

// Import after mocks
import {
  parseSpreadsheet,
  writeSpreadsheet,
  workbookToJson,
} from '@/lib/canvas/spreadsheet-io'
import type { WorkbookData } from '@/lib/canvas/spreadsheet-io'
import {
  readFile,
  writeFile,
  readTextFile,
  writeTextFile,
} from '@tauri-apps/plugin-fs'

const mockReadFile = readFile as ReturnType<typeof vi.fn>
const mockWriteFile = writeFile as ReturnType<typeof vi.fn>
const mockReadTextFile = readTextFile as ReturnType<typeof vi.fn>
const mockWriteTextFile = writeTextFile as ReturnType<typeof vi.fn>

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Build a minimal XLSX Uint8Array from an array of sheet descriptors using ExcelJS. */
async function buildXlsxBuffer(
  sheets: { name: string; data: unknown[][]; formulae?: Record<string, string> }[],
): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook()
  for (const s of sheets) {
    const ws = wb.addWorksheet(s.name)
    for (const row of s.data) {
      ws.addRow(row)
    }
    if (s.formulae) {
      for (const [cellAddr, formula] of Object.entries(s.formulae)) {
        const cell = ws.getCell(cellAddr)
        cell.value = { formula } as ExcelJS.CellFormulaValue
      }
    }
  }
  const arrayBuffer = await wb.xlsx.writeBuffer()
  return new Uint8Array(arrayBuffer)
}

/** Simple CSV string helper. */
function csv(...rows: string[][]): string {
  return rows.map((r) => r.join(',')).join('\n')
}

/** Simple TSV string helper. */
function tsv(...rows: string[][]): string {
  return rows.map((r) => r.join('\t')).join('\n')
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('spreadsheet-io', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  // =========================================================================
  // parseSpreadsheet
  // =========================================================================
  describe('parseSpreadsheet', () => {
    test('2.3-UNIT-001: parses CSV file into headers and rows', async () => {
      const csvData = csv(
        ['Name', 'Age', 'City'],
        ['Alice', '30', 'Portland'],
        ['Bob', '25', 'Seattle'],
      )
      mockReadTextFile.mockResolvedValue(csvData)

      const result = await parseSpreadsheet('/data/people.csv')

      expect(mockReadTextFile).toHaveBeenCalledWith('/data/people.csv')
      expect(result.format).toBe('csv')
      expect(result.fileName).toBe('people.csv')
      expect(result.sheets).toHaveLength(1)

      const sheet = result.sheets[0]
      expect(sheet.headers).toEqual(['Name', 'Age', 'City'])
      expect(sheet.rows).toHaveLength(2)
      expect(sheet.rows[0]).toMatchObject({ Name: 'Alice', Age: '30', City: 'Portland' })
      expect(sheet.rows[1]).toMatchObject({ Name: 'Bob', Age: '25', City: 'Seattle' })
    })

    test('2.3-UNIT-002: parses TSV file with tab-separated data', async () => {
      const tsvData = tsv(
        ['Product', 'Price', 'Qty'],
        ['Widget', '9.99', '100'],
        ['Gadget', '24.50', '50'],
      )
      mockReadTextFile.mockResolvedValue(tsvData)

      const result = await parseSpreadsheet('/data/inventory.tsv')

      expect(mockReadTextFile).toHaveBeenCalledWith('/data/inventory.tsv')
      expect(result.format).toBe('tsv')
      expect(result.sheets).toHaveLength(1)

      const sheet = result.sheets[0]
      expect(sheet.headers).toEqual(['Product', 'Price', 'Qty'])
      expect(sheet.rows).toHaveLength(2)
      expect(sheet.rows[0]).toMatchObject({ Product: 'Widget', Price: '9.99', Qty: '100' })
    })

    test('2.3-UNIT-003: parses XLSX binary file via readFile', async () => {
      const xlsxBuf = await buildXlsxBuffer([
        {
          name: 'Sales',
          data: [
            ['Region', 'Q1', 'Q2'],
            ['North', 100, 200],
            ['South', 150, 300],
          ],
        },
      ])
      mockReadFile.mockResolvedValue(xlsxBuf)

      const result = await parseSpreadsheet('/reports/sales.xlsx')

      // Should use readFile (binary), not readTextFile
      expect(mockReadFile).toHaveBeenCalledWith('/reports/sales.xlsx')
      expect(mockReadTextFile).not.toHaveBeenCalled()
      expect(result.format).toBe('xlsx')
      expect(result.sheets).toHaveLength(1)
      expect(result.sheets[0].name).toBe('Sales')
      expect(result.sheets[0].rows).toHaveLength(2)
      // Values returned as strings
      expect(result.sheets[0].rows[0]).toMatchObject({ Region: 'North', Q1: '100', Q2: '200' })
    })

    test('2.3-UNIT-004: extracts headers from first row', async () => {
      const csvData = csv(
        ['First Name', 'Last Name', 'Email', 'Phone'],
        ['Jane', 'Doe', 'jane@example.com', '555-1234'],
      )
      mockReadTextFile.mockResolvedValue(csvData)

      const result = await parseSpreadsheet('/contacts.csv')
      const sheet = result.sheets[0]

      expect(sheet.headers).toEqual(['First Name', 'Last Name', 'Email', 'Phone'])
      expect(sheet.headers).toHaveLength(4)
    })

    test('2.3-UNIT-005: extracts formula strings from worksheets', async () => {
      const xlsxBuf = await buildXlsxBuffer([
        {
          name: 'Budget',
          data: [
            ['Item', 'Cost', 'Tax', 'Total'],
            ['Laptop', 1000, 80, 1080],
          ],
          formulae: {
            C2: 'B2*0.08',
            D2: 'B2+C2',
          },
        },
      ])
      mockReadFile.mockResolvedValue(xlsxBuf)

      const result = await parseSpreadsheet('/budget.xlsx')
      const sheet = result.sheets[0]

      expect(sheet.formulae).toBeDefined()
      expect(sheet.formulae['C2']).toBe('B2*0.08')
      expect(sheet.formulae['D2']).toBe('B2+C2')
    })

    test('2.3-UNIT-006: rejects files over 10MB size limit', async () => {
      // Mock readTextFile returning a string just over 10MB
      const elevenMB = 'x'.repeat(11 * 1024 * 1024)
      mockReadTextFile.mockResolvedValue(elevenMB)

      await expect(parseSpreadsheet('/huge.csv')).rejects.toThrow(/10\s*MB|size|too large/i)
    })

    test('2.3-UNIT-007: handles multi-sheet workbooks', async () => {
      const xlsxBuf = await buildXlsxBuffer([
        {
          name: 'Revenue',
          data: [
            ['Month', 'Amount'],
            ['Jan', 5000],
            ['Feb', 6000],
          ],
        },
        {
          name: 'Expenses',
          data: [
            ['Category', 'Amount'],
            ['Rent', 2000],
            ['Utils', 500],
          ],
        },
      ])
      mockReadFile.mockResolvedValue(xlsxBuf)

      const result = await parseSpreadsheet('/financials.xlsx')

      expect(result.sheets).toHaveLength(2)
      expect(result.sheets[0].name).toBe('Revenue')
      expect(result.sheets[0].rows).toHaveLength(2)
      expect(result.sheets[1].name).toBe('Expenses')
      expect(result.sheets[1].rows).toHaveLength(2)
    })

    test('2.3-UNIT-008: handles empty worksheets', async () => {
      const xlsxBuf = await buildXlsxBuffer([
        {
          name: 'Empty',
          data: [],
        },
      ])
      mockReadFile.mockResolvedValue(xlsxBuf)

      const result = await parseSpreadsheet('/empty.xlsx')

      expect(result.sheets).toHaveLength(1)
      expect(result.sheets[0].name).toBe('Empty')
      expect(result.sheets[0].headers).toEqual([])
      expect(result.sheets[0].rows).toEqual([])
    })

    test('2.3-UNIT-009: rejects spreadsheets with >1M cells (ZIP bomb protection)', async () => {
      // Create a workbook with a sheet that has >1M cells in its dimensions
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet('Huge')
      // Set cells at extreme positions to force large rowCount/columnCount
      ws.getCell(1, 1).value = 'start'
      ws.getCell(1001, 1025).value = 'end'
      const arrayBuffer = await wb.xlsx.writeBuffer()
      const xlsxBuf = new Uint8Array(arrayBuffer)
      mockReadFile.mockResolvedValue(xlsxBuf)

      await expect(parseSpreadsheet('/zipbomb.xlsx')).rejects.toThrow(/cell|limit|too many|1,?000,?000/i)
    })

    test('2.3-UNIT-020: rejects unsupported .xls format with helpful error', async () => {
      await expect(parseSpreadsheet('/legacy/data.xls')).rejects.toThrow(
        /unsupported.*format|convert.*\.xlsx/i,
      )
    })

    test('2.3-UNIT-021: rejects unsupported .ods format with helpful error', async () => {
      await expect(parseSpreadsheet('/docs/sheet.ods')).rejects.toThrow(
        /unsupported.*format|convert.*\.xlsx/i,
      )
    })
  })

  // =========================================================================
  // writeSpreadsheet
  // =========================================================================
  describe('writeSpreadsheet', () => {
    /** Minimal WorkbookData factory. */
    function makeWorkbook(overrides: Partial<WorkbookData> = {}): WorkbookData {
      return {
        sheets: [
          {
            name: 'Sheet1',
            headers: ['A', 'B'],
            rows: [{ A: '1', B: '2' }],
            formulae: {},
          },
        ],
        activeSheet: 0,
        fileName: 'test.csv',
        format: 'csv',
        ...overrides,
      }
    }

    test('2.3-UNIT-010: writes CSV as text via writeTextFile', async () => {
      mockWriteTextFile.mockResolvedValue(undefined)

      const data = makeWorkbook({
        fileName: 'output.csv',
        format: 'csv',
        sheets: [
          {
            name: 'Sheet1',
            headers: ['Name', 'Value'],
            rows: [
              { Name: 'foo', Value: '10' },
              { Name: 'bar', Value: '20' },
            ],
            formulae: {},
          },
        ],
      })

      await writeSpreadsheet('/output.csv', data)

      expect(mockWriteTextFile).toHaveBeenCalled()
      expect(mockWriteFile).not.toHaveBeenCalled()

      const [path, content] = mockWriteTextFile.mock.calls[0]
      expect(path).toBe('/output.csv')
      // CSV should contain the headers and rows
      expect(content).toContain('Name')
      expect(content).toContain('Value')
      expect(content).toContain('foo')
      expect(content).toContain('bar')
    })

    test('2.3-UNIT-011: writes TSV with tab separator', async () => {
      mockWriteTextFile.mockResolvedValue(undefined)

      const data = makeWorkbook({
        fileName: 'output.tsv',
        format: 'tsv',
        sheets: [
          {
            name: 'Sheet1',
            headers: ['Col1', 'Col2'],
            rows: [{ Col1: 'a', Col2: 'b' }],
            formulae: {},
          },
        ],
      })

      await writeSpreadsheet('/output.tsv', data)

      expect(mockWriteTextFile).toHaveBeenCalled()
      const [, content] = mockWriteTextFile.mock.calls[0]
      // TSV uses tab as separator
      expect(content).toMatch(/Col1\tCol2/)
      expect(content).toMatch(/a\tb/)
    })

    test('2.3-UNIT-012: writes XLSX as binary via writeFile', async () => {
      mockWriteFile.mockResolvedValue(undefined)

      const data = makeWorkbook({
        fileName: 'output.xlsx',
        format: 'xlsx',
      })

      await writeSpreadsheet('/output.xlsx', data)

      expect(mockWriteFile).toHaveBeenCalled()
      expect(mockWriteTextFile).not.toHaveBeenCalled()

      const [path, binaryData] = mockWriteFile.mock.calls[0]
      expect(path).toBe('/output.xlsx')
      expect(binaryData).toBeInstanceOf(Uint8Array)
    })

    test('2.3-UNIT-013: preserves formula strings on write', async () => {
      mockWriteFile.mockResolvedValue(undefined)

      const data = makeWorkbook({
        fileName: 'formulas.xlsx',
        format: 'xlsx',
        sheets: [
          {
            name: 'Budget',
            headers: ['Item', 'Cost', 'Tax'],
            rows: [{ Item: 'Laptop', Cost: 1000, Tax: 80 }],
            formulae: { C2: 'B2*0.08' },
          },
        ],
      })

      await writeSpreadsheet('/formulas.xlsx', data)

      expect(mockWriteFile).toHaveBeenCalled()

      // Parse the written binary back to verify formulae survived the round-trip
      const [, binaryData] = mockWriteFile.mock.calls[0]
      const wb = new ExcelJS.Workbook()
      await wb.xlsx.load(binaryData as Parameters<typeof wb.xlsx.load>[0])
      const ws = wb.worksheets[0]
      const cellC2 = ws.getCell('C2')
      const cellValue = cellC2.value as ExcelJS.CellFormulaValue
      expect(cellValue?.formula).toBe('B2*0.08')
    })

    test('2.3-UNIT-014: rejects unsupported .ods format on write', async () => {
      const data = makeWorkbook({
        fileName: 'output.ods',
        format: 'ods' as WorkbookData['format'],
      })

      await expect(writeSpreadsheet('/output.ods', data)).rejects.toThrow(
        /unsupported.*format|convert.*\.xlsx/i,
      )
    })

    test('2.3-UNIT-015: sanitizes CSV injection characters on CSV export', async () => {
      mockWriteTextFile.mockResolvedValue(undefined)

      const data = makeWorkbook({
        fileName: 'danger.csv',
        format: 'csv',
        sheets: [
          {
            name: 'Sheet1',
            headers: ['Label', 'Formula'],
            rows: [
              { Label: '=cmd|"/C calc"!A0', Formula: 'safe' },
              { Label: '+SUM(A1:A2)', Formula: 'ok' },
              { Label: '-1+1', Formula: 'fine' },
              { Label: '@SUM(A1)', Formula: 'good' },
              { Label: '\tcmd', Formula: 'tab' },
              { Label: '\rcmd', Formula: 'cr' },
            ],
            formulae: {},
          },
        ],
      })

      await writeSpreadsheet('/danger.csv', data)

      const [, content] = mockWriteTextFile.mock.calls[0]
      // Each dangerous value should be prefixed with a single quote
      // to prevent spreadsheet applications from interpreting them
      expect(content).toContain("'=cmd")
      expect(content).toContain("'+SUM")
      expect(content).toContain("'-1+1")
      expect(content).toContain("'@SUM")
      // Safe values should NOT be prefixed
      expect(content).not.toMatch(/'safe/)
      expect(content).not.toMatch(/'ok/)
      expect(content).not.toMatch(/'fine/)
      expect(content).not.toMatch(/'good/)
    })

    test('2.3-UNIT-016: sanitizes CSV injection characters on TSV export', async () => {
      mockWriteTextFile.mockResolvedValue(undefined)

      const data = makeWorkbook({
        fileName: 'danger.tsv',
        format: 'tsv',
        sheets: [
          {
            name: 'Sheet1',
            headers: ['Value'],
            rows: [
              { Value: '=HYPERLINK("http://evil.com","Click")' },
              { Value: '+cmd' },
            ],
            formulae: {},
          },
        ],
      })

      await writeSpreadsheet('/danger.tsv', data)

      const [, content] = mockWriteTextFile.mock.calls[0]
      // Injection chars should be sanitized in TSV too
      expect(content).toContain("'=HYPERLINK")
      expect(content).toContain("'+cmd")
    })

    test('2.3-UNIT-017: preserves legitimate negative numbers in CSV export', async () => {
      mockWriteTextFile.mockResolvedValue(undefined)

      const data = makeWorkbook({
        fileName: 'numbers.csv',
        format: 'csv',
        sheets: [
          {
            name: 'Sheet1',
            headers: ['Amount'],
            rows: [
              { Amount: -42 },
              { Amount: -3.14 },
              { Amount: 0 },
              { Amount: 100 },
            ],
            formulae: {},
          },
        ],
      })

      await writeSpreadsheet('/numbers.csv', data)

      const [, content] = mockWriteTextFile.mock.calls[0]
      // Numeric negatives should NOT be sanitized (they are numbers, not strings)
      expect(content).toContain('-42')
      expect(content).toContain('-3.14')
      // Should not have quote-prefixed numbers
      expect(content).not.toMatch(/'-42/)
      expect(content).not.toMatch(/'-3\.14/)
    })

    test('2.3-UNIT-022: rejects unsupported .xls format on write', async () => {
      const data = makeWorkbook({
        fileName: 'output.xls',
        format: 'xls' as WorkbookData['format'],
      })

      await expect(writeSpreadsheet('/output.xls', data)).rejects.toThrow(
        /unsupported.*format|convert.*\.xlsx/i,
      )
    })
  })

  // =========================================================================
  // workbookToJson
  // =========================================================================
  describe('workbookToJson', () => {
    test('2.3-UNIT-018: converts WorkbookData to serializable JSON', () => {
      const data: WorkbookData = {
        sheets: [
          {
            name: 'Users',
            headers: ['id', 'name', 'active'],
            rows: [
              { id: 1, name: 'Alice', active: true },
              { id: 2, name: 'Bob', active: false },
            ],
            formulae: { C2: 'AND(A2>0,B2<>"")' },
          },
          {
            name: 'Summary',
            headers: ['metric', 'value'],
            rows: [{ metric: 'total', value: 2 }],
            formulae: {},
          },
        ],
        activeSheet: 0,
        fileName: 'users.xlsx',
        format: 'xlsx',
      }

      const json = workbookToJson(data)

      // Should be a plain object (serializable, no class instances)
      expect(json).toEqual(expect.objectContaining({
        fileName: 'users.xlsx',
        format: 'xlsx',
        activeSheet: 0,
        sheetCount: 2,
      }))

      // Should contain sheets array with data
      expect(json.sheets).toBeDefined()
      expect(Array.isArray(json.sheets)).toBe(true)
      const sheets = json.sheets as Record<string, unknown>[]
      expect(sheets).toHaveLength(2)

      expect(sheets[0]).toEqual(expect.objectContaining({
        name: 'Users',
        headers: ['id', 'name', 'active'],
        rowCount: 2,
      }))
      expect((sheets[0] as Record<string, unknown>).rows).toBeDefined()

      // Verify round-trip: JSON.parse(JSON.stringify(json)) should be identical
      const roundTripped = JSON.parse(JSON.stringify(json))
      expect(roundTripped).toEqual(json)
    })
  })
})
