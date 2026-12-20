/**
 * Canvas Persistence Tests
 * Phase 2: Per-Session Canvas State — Persistence Layer
 *
 * Tests for saveCanvasState, loadCanvasState, and deleteCanvasState.
 * Mocks the db singleton to verify raw SQL operations.
 */

import { describe, test, expect, vi, beforeEach } from 'vitest'

// Mock the database singleton
vi.mock('@/db', () => ({
  db: {
    execute: vi.fn(),
    select: vi.fn(),
  },
}))

// Mock logger to suppress noise
vi.mock('@/lib/logger', () => ({
  logger: {
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
  },
}))

import {
  saveCanvasState,
  loadCanvasState,
  deleteCanvasState,
} from '@/lib/canvas/canvas-persistence'
import type { CanvasStateToPersist } from '@/lib/canvas/canvas-persistence'
import { db } from '@/db'

const mockExecute = db.execute as ReturnType<typeof vi.fn>
const mockSelect = db.select as ReturnType<typeof vi.fn>

describe('canvas-persistence', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  // ── saveCanvasState ────────────────────────────────────────────

  describe('saveCanvasState', () => {
    const validState: CanvasStateToPersist = {
      conversationId: 'conv_test-123',
      openTabs: JSON.stringify([{ id: 'tab1', filePath: '/test.md' }]),
      activeTabId: 'tab1',
      mode: 'document',
      activeFilePath: '/test.md',
      widgetSpec: null,
      widgetTitle: null,
      isCanvasOpen: true,
      canvases: null,
    }

    test('saves canvas state with upsert (INSERT OR REPLACE)', async () => {
      mockExecute.mockResolvedValue(undefined)

      await saveCanvasState(validState)

      expect(mockExecute).toHaveBeenCalledTimes(1)
      const [sql, params] = mockExecute.mock.calls[0]

      // Should use INSERT ... ON CONFLICT DO UPDATE
      expect(sql).toMatch(/INSERT/i)
      expect(sql).toMatch(/ON CONFLICT/i)
      expect(sql).toMatch(/DO UPDATE/i)

      // Params should include conversationId and all fields
      expect(params).toContain('conv_test-123')
      expect(params).toContain('tab1')
      expect(params).toContain('document')
      expect(params).toContain('/test.md')
    })

    test('saves state with null optional fields', async () => {
      mockExecute.mockResolvedValue(undefined)

      const minimalState: CanvasStateToPersist = {
        conversationId: 'conv_minimal',
        openTabs: '[]',
        activeTabId: null,
        mode: null,
        activeFilePath: null,
        widgetSpec: null,
        widgetTitle: null,
        isCanvasOpen: false,
        canvases: null,
      }

      await saveCanvasState(minimalState)

      expect(mockExecute).toHaveBeenCalledTimes(1)
      const [, params] = mockExecute.mock.calls[0]
      expect(params).toContain('conv_minimal')
      expect(params).toContain(null) // activeTabId
    })

    test('upsert updates existing row on conflict', async () => {
      mockExecute.mockResolvedValue(undefined)

      // Save twice with same conversationId
      await saveCanvasState(validState)
      await saveCanvasState({ ...validState, mode: 'code' })

      expect(mockExecute).toHaveBeenCalledTimes(2)
      // Both should use the same upsert SQL
      const sql1 = mockExecute.mock.calls[0][0] as string
      const sql2 = mockExecute.mock.calls[1][0] as string
      expect(sql1).toBe(sql2)
    })

    test('stores isCanvasOpen as integer (0 or 1)', async () => {
      mockExecute.mockResolvedValue(undefined)

      await saveCanvasState({ ...validState, isCanvasOpen: true })
      const paramsTrue = mockExecute.mock.calls[0][1]
      // isCanvasOpen=true should be stored as 1
      expect(paramsTrue).toContain(1)

      await saveCanvasState({ ...validState, isCanvasOpen: false })
      const paramsFalse = mockExecute.mock.calls[1][1]
      // isCanvasOpen=false should be stored as 0
      expect(paramsFalse).toContain(0)
    })

    test('includes updated_at timestamp', async () => {
      mockExecute.mockResolvedValue(undefined)

      const before = new Date().toISOString()
      await saveCanvasState(validState)
      const after = new Date().toISOString()

      const [, params] = mockExecute.mock.calls[0]
      // Last param should be the updated_at timestamp
      const timestamps = (params as string[]).filter(
        (p) => typeof p === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(p)
      )
      expect(timestamps.length).toBeGreaterThanOrEqual(1)
      const ts = timestamps[timestamps.length - 1]
      expect(ts >= before).toBe(true)
      expect(ts <= after).toBe(true)
    })

    test('propagates DB errors on save', async () => {
      mockExecute.mockRejectedValue(new Error('SQLITE_BUSY'))

      await expect(saveCanvasState(validState)).rejects.toThrow('SQLITE_BUSY')
    })
  })

  // ── loadCanvasState ────────────────────────────────────────────

  describe('loadCanvasState', () => {
    test('returns saved state from DB', async () => {
      mockSelect.mockResolvedValue([
        {
          conversation_id: 'conv_test-123',
          open_tabs: '[{"id":"tab1"}]',
          active_tab_id: 'tab1',
          mode: 'document',
          active_file_path: '/test.md',
          widget_spec: null,
          widget_title: null,
          is_canvas_open: 1,
          updated_at: '2026-02-16T10:00:00Z',
        },
      ])

      const result = await loadCanvasState('conv_test-123')

      expect(result).not.toBeNull()
      expect(result!.conversationId).toBe('conv_test-123')
      expect(result!.openTabs).toBe('[{"id":"tab1"}]')
      expect(result!.activeTabId).toBe('tab1')
      expect(result!.mode).toBe('document')
      expect(result!.activeFilePath).toBe('/test.md')
      expect(result!.widgetSpec).toBeNull()
      expect(result!.widgetTitle).toBeNull()
      expect(result!.isCanvasOpen).toBe(true)
    })

    test('returns null when no state exists for conversationId', async () => {
      mockSelect.mockResolvedValue([])

      const result = await loadCanvasState('conv_nonexistent')

      expect(result).toBeNull()
    })

    test('converts is_canvas_open integer to boolean', async () => {
      mockSelect.mockResolvedValue([
        {
          conversation_id: 'conv_closed',
          open_tabs: '[]',
          active_tab_id: null,
          mode: null,
          active_file_path: null,
          widget_spec: null,
          widget_title: null,
          is_canvas_open: 0,
          updated_at: '2026-02-16T10:00:00Z',
        },
      ])

      const result = await loadCanvasState('conv_closed')
      expect(result!.isCanvasOpen).toBe(false)
    })

    test('returns null and logs warning on DB error (does not throw)', async () => {
      mockSelect.mockRejectedValue(new Error('SQLITE_CORRUPT'))

      const result = await loadCanvasState('conv_broken')

      expect(result).toBeNull()
      // Should not throw — error is caught and logged
    })

    test('passes correct SQL with conversation_id parameter', async () => {
      mockSelect.mockResolvedValue([])

      await loadCanvasState('conv_specific')

      expect(mockSelect).toHaveBeenCalledTimes(1)
      const [sql, params] = mockSelect.mock.calls[0]
      expect(sql).toMatch(/SELECT/i)
      expect(sql).toMatch(/canvas_state/i)
      expect(sql).toMatch(/conversation_id/i)
      expect(params).toContain('conv_specific')
    })
  })

  // ── deleteCanvasState ──────────────────────────────────────────

  describe('deleteCanvasState', () => {
    test('deletes canvas state by conversationId', async () => {
      mockExecute.mockResolvedValue(undefined)

      await deleteCanvasState('conv_to_delete')

      expect(mockExecute).toHaveBeenCalledTimes(1)
      const [sql, params] = mockExecute.mock.calls[0]
      expect(sql).toMatch(/DELETE/i)
      expect(sql).toMatch(/canvas_state/i)
      expect(params).toContain('conv_to_delete')
    })

    test('does not throw if no row exists', async () => {
      mockExecute.mockResolvedValue(undefined)

      // Should not throw
      await expect(deleteCanvasState('conv_nonexistent')).resolves.toBeUndefined()
    })

    test('propagates DB errors on delete', async () => {
      mockExecute.mockRejectedValue(new Error('SQLITE_READONLY'))

      await expect(deleteCanvasState('conv_fail')).rejects.toThrow('SQLITE_READONLY')
    })
  })

  // ── htmlContent persistence (IMPL-008, P3) ──────────────────────
  //
  // Per-tab `htmlContent` was moved into TabState by IMPL-007. It rides the
  // SAME `open_tabs` JSON-TEXT column (verified: src/db/schema/canvasState.ts
  // `openTabs: text('open_tabs')`), so it persists with NO schema migration —
  // it is just another field inside the serialized TabState[] array. These
  // tests guard that the save writer passes htmlContent through unchanged and
  // the load reader returns it intact, including the backward-compat case
  // where a legacy row's tabs predate the field.
  describe('htmlContent persistence (IMPL-008)', () => {
    test('saveCanvasState writes per-tab htmlContent into the open_tabs JSON column', async () => {
      mockExecute.mockResolvedValue(undefined)

      const openTabs = JSON.stringify([
        {
          id: 'tab-html',
          filePath: 'buffer://html-artifact-tab-html',
          fileName: 'Report',
          extension: 'html',
          mode: 'htmlpreview',
          isDirty: false,
          htmlContent: '<section>Persisted body</section>',
        },
      ])
      const state: CanvasStateToPersist = {
        conversationId: 'conv_html_save',
        openTabs,
        activeTabId: 'tab-html',
        mode: 'htmlpreview',
        activeFilePath: 'buffer://html-artifact-tab-html',
        widgetSpec: null,
        widgetTitle: null,
        isCanvasOpen: true,
        canvases: null,
      }

      await saveCanvasState(state)

      // The bound param for open_tabs is the verbatim JSON string — it must
      // contain the HTML body (no separate column, no migration).
      const [, params] = mockExecute.mock.calls[0]
      const persistedOpenTabs = (params as unknown[]).find(
        (p) => typeof p === 'string' && p.includes('htmlContent'),
      ) as string
      expect(persistedOpenTabs).toContain('Persisted body')
      expect(JSON.parse(persistedOpenTabs)[0].htmlContent).toBe(
        '<section>Persisted body</section>',
      )
    })

    test('loadCanvasState restores per-tab htmlContent from the open_tabs JSON column', async () => {
      const openTabs = JSON.stringify([
        {
          id: 'tab-html',
          filePath: 'buffer://html-artifact-tab-html',
          fileName: 'Report',
          extension: 'html',
          mode: 'htmlpreview',
          isDirty: false,
          htmlContent: '<div>Loaded from DB</div>',
        },
      ])
      mockSelect.mockResolvedValue([
        {
          conversation_id: 'conv_html_load',
          open_tabs: openTabs,
          active_tab_id: 'tab-html',
          mode: 'htmlpreview',
          active_file_path: 'buffer://html-artifact-tab-html',
          widget_spec: null,
          widget_title: null,
          is_canvas_open: 1,
          updated_at: '2026-01-01T00:00:00Z',
        },
      ])

      const result = await loadCanvasState('conv_html_load')

      expect(result).not.toBeNull()
      // loadCanvasState returns the raw JSON string; the store parses it later.
      const tabs = JSON.parse(result!.openTabs)
      expect(tabs[0].htmlContent).toBe('<div>Loaded from DB</div>')
    })

    test('round-trip: htmlContent survives save -> load unchanged', async () => {
      mockExecute.mockResolvedValue(undefined)

      const openTabs = JSON.stringify([
        {
          id: 'tab-a',
          filePath: 'buffer://a',
          fileName: 'A',
          extension: 'html',
          mode: 'htmlpreview',
          isDirty: false,
          htmlContent: '<article>Round trip</article>',
        },
      ])
      const original: CanvasStateToPersist = {
        conversationId: 'conv_html_rt',
        openTabs,
        activeTabId: 'tab-a',
        mode: 'htmlpreview',
        activeFilePath: 'buffer://a',
        widgetSpec: null,
        widgetTitle: null,
        isCanvasOpen: true,
        canvases: null,
      }

      await saveCanvasState(original)

      // DB echoes back exactly what was written into the TEXT column.
      mockSelect.mockResolvedValue([
        {
          conversation_id: original.conversationId,
          open_tabs: original.openTabs,
          active_tab_id: original.activeTabId,
          mode: original.mode,
          active_file_path: original.activeFilePath,
          widget_spec: original.widgetSpec,
          widget_title: original.widgetTitle,
          is_canvas_open: 1,
          updated_at: '2026-01-01T00:00:00Z',
        },
      ])

      const loaded = await loadCanvasState(original.conversationId)
      expect(loaded?.openTabs).toBe(original.openTabs)
      expect(JSON.parse(loaded!.openTabs)[0].htmlContent).toBe(
        '<article>Round trip</article>',
      )
    })

    test('preserves distinct htmlContent across multiple tabs (incl. null for non-HTML tabs)', async () => {
      const openTabs = JSON.stringify([
        { id: 'a', filePath: 'buffer://a', fileName: 'A', extension: 'html', mode: 'htmlpreview', isDirty: false, htmlContent: '<p>A</p>' },
        { id: 'b', filePath: 'buffer://b', fileName: 'B', extension: 'html', mode: 'htmlpreview', isDirty: false, htmlContent: '<p>B</p>' },
        { id: 'c', filePath: '/notes.md', fileName: 'notes.md', extension: 'md', mode: 'document', isDirty: false, htmlContent: null },
      ])
      mockSelect.mockResolvedValue([
        {
          conversation_id: 'conv_html_multi',
          open_tabs: openTabs,
          active_tab_id: 'a',
          mode: 'htmlpreview',
          active_file_path: 'buffer://a',
          widget_spec: null,
          widget_title: null,
          is_canvas_open: 1,
          updated_at: '2026-01-01T00:00:00Z',
        },
      ])

      const result = await loadCanvasState('conv_html_multi')
      const tabs = JSON.parse(result!.openTabs)
      expect(tabs.map((t: { htmlContent: string | null }) => t.htmlContent)).toEqual([
        '<p>A</p>',
        '<p>B</p>',
        null,
      ])
    })

    test('backward-compat: legacy tab JSON without htmlContent loads without error', async () => {
      // Row written before IMPL-007 — tab objects have NO htmlContent field.
      const legacyOpenTabs = JSON.stringify([
        { id: 'legacy-1', filePath: '/old.md', fileName: 'old.md', extension: 'md', mode: 'document', isDirty: false },
      ])
      mockSelect.mockResolvedValue([
        {
          conversation_id: 'conv_legacy',
          open_tabs: legacyOpenTabs,
          active_tab_id: 'legacy-1',
          mode: 'document',
          active_file_path: '/old.md',
          widget_spec: null,
          widget_title: null,
          is_canvas_open: 1,
          updated_at: '2026-01-01T00:00:00Z',
        },
      ])

      const result = await loadCanvasState('conv_legacy')

      expect(result).not.toBeNull()
      const tabs = JSON.parse(result!.openTabs)
      // Absent field deserializes to undefined — treated as "no HTML", no crash.
      expect(tabs[0].htmlContent).toBeUndefined()
      expect(tabs[0].filePath).toBe('/old.md')
    })
  })
})
