/**
 * Sheet Operations Tests
 * Story 2.8: Pure data operations against WorkbookData for MCP tool interception.
 *
 * RED phase: All 21 tests expected to fail against stub implementation.
 */

import { describe, test, expect } from 'vitest'
import type { WorkbookData } from '@/lib/canvas/spreadsheet-io'
import {
  sheetGetData,
  sheetSetCell,
  sheetAddRow,
  sheetDeleteRows,
  sheetQuery,
  sanitizeForMcpResponse,
} from '@/lib/canvas/sheet-operations'

// ── Shared Test Fixture ──────────────────────────────────────────────

function makeTestWorkbook(): WorkbookData {
  return {
    sheets: [
      {
        name: 'Sheet1',
        headers: ['Name', 'Score', 'Grade'],
        rows: [
          { Name: 'Alice', Score: '95', Grade: 'A' },
          { Name: 'Bob', Score: '82', Grade: 'B' },
          { Name: 'Charlie', Score: '78', Grade: 'C' },
          { Name: 'Diana', Score: '91', Grade: 'A' },
          { Name: 'Eve', Score: '65', Grade: 'D' },
        ],
        formulae: {},
      },
    ],
    activeSheet: 0,
    fileName: 'test.csv',
    format: 'csv',
  }
}

function makeMultiSheetWorkbook(): WorkbookData {
  return {
    sheets: [
      {
        name: 'Students',
        headers: ['Name', 'Score'],
        rows: [
          { Name: 'Alice', Score: '95' },
          { Name: 'Bob', Score: '82' },
        ],
        formulae: {},
      },
      {
        name: 'Teachers',
        headers: ['Name', 'Subject'],
        rows: [
          { Name: 'Smith', Subject: 'Math' },
          { Name: 'Jones', Subject: 'English' },
        ],
        formulae: {},
      },
    ],
    activeSheet: 0,
    fileName: 'school.xlsx',
    format: 'xlsx',
  }
}

// ── sheetGetData ─────────────────────────────────────────────────────

describe('sheetGetData', () => {
  test('2.8-UNIT-001: returns all rows by default', () => {
    const wb = makeTestWorkbook()
    const result = sheetGetData(wb, {})

    expect(result).toHaveLength(5)
    expect(result[0]).toEqual({ Name: 'Alice', Score: '95', Grade: 'A' })
    expect(result[4]).toEqual({ Name: 'Eve', Score: '65', Grade: 'D' })
  })

  test('2.8-UNIT-002: respects limit and offset', () => {
    const wb = makeTestWorkbook()
    const result = sheetGetData(wb, { limit: 2, offset: 1 })

    expect(result).toHaveLength(2)
    expect(result[0]).toEqual({ Name: 'Bob', Score: '82', Grade: 'B' })
    expect(result[1]).toEqual({ Name: 'Charlie', Score: '78', Grade: 'C' })
  })

  test('2.8-UNIT-003: filters columns', () => {
    const wb = makeTestWorkbook()
    const result = sheetGetData(wb, { columns: ['Name', 'Grade'] })

    expect(result).toHaveLength(5)
    expect(result[0]).toEqual({ Name: 'Alice', Grade: 'A' })
    // Should not include Score column
    expect(result[0]).not.toHaveProperty('Score')
  })
})

// ── sheetSetCell ─────────────────────────────────────────────────────

describe('sheetSetCell', () => {
  test('2.8-UNIT-004: sets cell value by A1 reference', () => {
    const wb = makeTestWorkbook()
    // B2 = column B (Score), row 2 (index 1 = Bob)
    const result = sheetSetCell(wb, { cell: 'B2', value: '99' })

    expect(result.sheets[0].rows[1]).toEqual(
      expect.objectContaining({ Name: 'Bob', Score: '99' })
    )
    // Original should not be mutated
    expect(wb.sheets[0].rows[1].Score).toBe('82')
  })

  test('2.8-UNIT-005: stores formula when value starts with =', () => {
    const wb = makeTestWorkbook()
    const result = sheetSetCell(wb, { cell: 'B6', value: '=SUM(B1:B5)' })

    expect(result.sheets[0].formulae['B6']).toBe('=SUM(B1:B5)')
  })

  test('2.8-UNIT-006: extends rows if cell reference exceeds current row count', () => {
    const wb = makeTestWorkbook()
    // Row 8 does not exist (only 5 rows), should extend
    const result = sheetSetCell(wb, { cell: 'A8', value: 'Frank' })

    expect(result.sheets[0].rows.length).toBeGreaterThanOrEqual(8)
    expect(result.sheets[0].rows[7]).toEqual(
      expect.objectContaining({ Name: 'Frank' })
    )
  })
})

// ── sheetAddRow ──────────────────────────────────────────────────────

describe('sheetAddRow', () => {
  test('2.8-UNIT-007: appends row to sheet', () => {
    const wb = makeTestWorkbook()
    const result = sheetAddRow(wb, {
      data: { Name: 'Frank', Score: '88', Grade: 'B' },
    })

    expect(result.sheets[0].rows).toHaveLength(6)
    expect(result.sheets[0].rows[5]).toEqual({
      Name: 'Frank',
      Score: '88',
      Grade: 'B',
    })
    // Original should not be mutated
    expect(wb.sheets[0].rows).toHaveLength(5)
  })

  test('2.8-UNIT-008: targets specific sheet by name', () => {
    const wb = makeMultiSheetWorkbook()
    const result = sheetAddRow(wb, {
      data: { Name: 'Brown', Subject: 'Science' },
      sheetName: 'Teachers',
    })

    // Teachers sheet (index 1) should have the new row
    expect(result.sheets[1].rows).toHaveLength(3)
    expect(result.sheets[1].rows[2]).toEqual({
      Name: 'Brown',
      Subject: 'Science',
    })
    // Students sheet (index 0) should be unchanged
    expect(result.sheets[0].rows).toHaveLength(2)
  })
})

// ── sheetDeleteRows ──────────────────────────────────────────────────

describe('sheetDeleteRows', () => {
  test('2.8-UNIT-009: deletes rows by indices', () => {
    const wb = makeTestWorkbook()
    // Delete rows at index 0 (Alice) and 2 (Charlie)
    const result = sheetDeleteRows(wb, { indices: [0, 2] })

    expect(result.data.sheets[0].rows).toHaveLength(3)
    expect(result.deletedCount).toBe(2)
    // Remaining: Bob, Diana, Eve
    const names = result.data.sheets[0].rows.map((r) => r.Name)
    expect(names).toEqual(['Bob', 'Diana', 'Eve'])
  })

  test('2.8-UNIT-010: deletes rows by filter', () => {
    const wb = makeTestWorkbook()
    const result = sheetDeleteRows(wb, {
      filter: { column: 'Grade', value: 'A' },
    })

    expect(result.deletedCount).toBe(2) // Alice and Diana
    const names = result.data.sheets[0].rows.map((r) => r.Name)
    expect(names).toEqual(['Bob', 'Charlie', 'Eve'])
  })

  test('2.8-UNIT-011: returns snapshot for undo', () => {
    const wb = makeTestWorkbook()
    const result = sheetDeleteRows(wb, { indices: [1] })

    expect(result.snapshot).toHaveLength(1)
    expect(result.snapshot[0]).toEqual({
      Name: 'Bob',
      Score: '82',
      Grade: 'B',
    })
  })

  test('2.8-UNIT-012: rejects >50% deletion without confirm flag', () => {
    const wb = makeTestWorkbook()
    // Deleting 3 of 5 rows = 60% > 50%
    // Must throw a safety error (not a generic "Not implemented" error)
    expect(() => {
      sheetDeleteRows(wb, { indices: [0, 1, 2] })
    }).toThrow(/exceeds 50%|too many rows|safety|confirm/i)
  })

  test('2.8-UNIT-013: allows >50% deletion with confirm: true', () => {
    const wb = makeTestWorkbook()
    const result = sheetDeleteRows(wb, {
      indices: [0, 1, 2],
      confirm: true,
    })

    expect(result.deletedCount).toBe(3)
    expect(result.data.sheets[0].rows).toHaveLength(2)
    const names = result.data.sheets[0].rows.map((r) => r.Name)
    expect(names).toEqual(['Diana', 'Eve'])
  })
})

// ── sheetQuery ───────────────────────────────────────────────────────

describe('sheetQuery', () => {
  test('2.8-UNIT-014: filters with eq operator', () => {
    const wb = makeTestWorkbook()
    const result = sheetQuery(wb, {
      conditions: [{ column: 'Grade', operator: 'eq', value: 'A' }],
    })

    expect(result).toHaveLength(2)
    const names = result.map((r) => r.Name)
    expect(names).toContain('Alice')
    expect(names).toContain('Diana')
  })

  test('2.8-UNIT-015: filters with numeric comparisons (gt, gte, lt, lte)', () => {
    const wb = makeTestWorkbook()

    // gt 90: Alice (95), Diana (91)
    const gtResult = sheetQuery(wb, {
      conditions: [{ column: 'Score', operator: 'gt', value: '90' }],
    })
    expect(gtResult).toHaveLength(2)

    // gte 82: Alice (95), Bob (82), Diana (91)
    const gteResult = sheetQuery(wb, {
      conditions: [{ column: 'Score', operator: 'gte', value: '82' }],
    })
    expect(gteResult).toHaveLength(3)

    // lt 78: Eve (65)
    const ltResult = sheetQuery(wb, {
      conditions: [{ column: 'Score', operator: 'lt', value: '78' }],
    })
    expect(ltResult).toHaveLength(1)
    expect(ltResult[0].Name).toBe('Eve')

    // lte 78: Charlie (78), Eve (65)
    const lteResult = sheetQuery(wb, {
      conditions: [{ column: 'Score', operator: 'lte', value: '78' }],
    })
    expect(lteResult).toHaveLength(2)
  })

  test('2.8-UNIT-016: filters with string contains', () => {
    const wb = makeTestWorkbook()
    const result = sheetQuery(wb, {
      conditions: [{ column: 'Name', operator: 'contains', value: 'li' }],
    })

    // Alice and Charlie both contain "li"
    expect(result).toHaveLength(2)
    const names = result.map((r) => r.Name)
    expect(names).toContain('Alice')
    expect(names).toContain('Charlie')
  })

  test('2.8-UNIT-017: sorts results (numeric + string, asc + desc)', () => {
    const wb = makeTestWorkbook()

    // Sort by Score descending
    const descResult = sheetQuery(wb, {
      conditions: [],
      sortBy: 'Score',
      sortOrder: 'desc',
    })
    expect(descResult[0].Name).toBe('Alice') // 95
    expect(descResult[1].Name).toBe('Diana') // 91
    expect(descResult[4].Name).toBe('Eve') // 65

    // Sort by Name ascending (alphabetical)
    const ascResult = sheetQuery(wb, {
      conditions: [],
      sortBy: 'Name',
      sortOrder: 'asc',
    })
    expect(ascResult[0].Name).toBe('Alice')
    expect(ascResult[4].Name).toBe('Eve')
  })

  test('2.8-UNIT-018: combines conditions with AND', () => {
    const wb = makeTestWorkbook()
    const result = sheetQuery(wb, {
      conditions: [
        { column: 'Score', operator: 'gte', value: '80' },
        { column: 'Grade', operator: 'eq', value: 'A' },
      ],
    })

    // Score >= 80 AND Grade = A: Alice (95, A), Diana (91, A)
    expect(result).toHaveLength(2)
    const names = result.map((r) => r.Name)
    expect(names).toContain('Alice')
    expect(names).toContain('Diana')
  })

  test('2.8-UNIT-019: respects limit', () => {
    const wb = makeTestWorkbook()
    const result = sheetQuery(wb, {
      conditions: [],
      limit: 3,
    })

    expect(result).toHaveLength(3)
  })
})

// ── sanitizeForMcpResponse ───────────────────────────────────────────

describe('sanitizeForMcpResponse', () => {
  test('2.8-UNIT-020: truncates cell values >500 chars', () => {
    const longValue = 'x'.repeat(600)
    const rows = [{ Name: 'Alice', Bio: longValue }]

    const result = sanitizeForMcpResponse(rows)

    expect(typeof result[0].Bio).toBe('string')
    expect((result[0].Bio as string).length).toBeLessThanOrEqual(503) // 500 + "..."
    expect((result[0].Bio as string).endsWith('...')).toBe(true)
  })

  test('2.8-UNIT-021: passes through short values unchanged', () => {
    const rows = [
      { Name: 'Alice', Score: '95', Grade: 'A' },
      { Name: 'Bob', Score: '82', Grade: 'B' },
    ]

    const result = sanitizeForMcpResponse(rows)

    expect(result).toEqual(rows)
  })
})
