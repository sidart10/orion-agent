/**
 * Continuity Schema Tests (IMPL-001 + IMPL-007)
 *
 * Covers:
 * - emptyRecord() returns canonical empty shape with all required fields.
 * - normalize() preserves valid records and emits no warnings.
 * - normalize() trims oversize strings, arrays, and per-entry fields.
 * - normalize() drops malformed entries instead of throwing.
 * - normalize() enforces the total-size budget by trimming oldest history first.
 * - IMPL-007: compactEvents[] coercion, capping, and oldest-trim.
 */

import { describe, it, expect } from 'vitest'

import {
  emptyRecord,
  normalize,
  CAP_STRING,
  CAP_BODY,
  CAP_DECISIONS,
  CAP_RECENT_EXCHANGE,
  CAP_COMPACT_SUMMARIES,
  CAP_COMPACT_EVENTS,
  CAP_TOTAL_BYTES,
  SCHEMA_VERSION,
} from '../../../../src-tauri/sidecar/continuity/schema.mjs'

describe('continuity schema', () => {
  describe('emptyRecord()', () => {
    it('returns a record with all required fields and schemaVersion', () => {
      const r = emptyRecord('conv-1')
      expect(r.schemaVersion).toBe(SCHEMA_VERSION)
      expect(r.conversationId).toBe('conv-1')
      expect(r.sdkSessionId).toBeNull()
      expect(typeof r.createdAt).toBe('string')
      expect(typeof r.updatedAt).toBe('string')
      expect(Array.isArray(r.engines)).toBe(true)
      expect(r.currentObjective).toBeNull()
      expect(Array.isArray(r.userDirectives)).toBe(true)
      expect(Array.isArray(r.sourceOfTruth)).toBe(true)
      expect(Array.isArray(r.decisions)).toBe(true)
      expect(Array.isArray(r.filesTouched)).toBe(true)
      expect(Array.isArray(r.artifacts)).toBe(true)
      expect(Array.isArray(r.pendingActions)).toBe(true)
      expect(Array.isArray(r.openQuestions)).toBe(true)
      expect(Array.isArray(r.verification)).toBe(true)
      expect(Array.isArray(r.compactSummaries)).toBe(true)
      expect(Array.isArray(r.compactEvents)).toBe(true)
      expect(Array.isArray(r.recentExchange)).toBe(true)
    })

    it('allows a missing conversationId and produces a record with null id', () => {
      const r = emptyRecord()
      expect(r.conversationId).toBeNull()
    })
  })

  describe('normalize()', () => {
    it('preserves valid records and emits no warnings', () => {
      const input = {
        schemaVersion: SCHEMA_VERSION,
        conversationId: 'conv-x',
        currentObjective: 'Ship continuity',
        decisions: [
          { id: 'D-001', text: 'Use file-backed continuity', source: 'user', ts: '2026-05-27T00:00:00Z' },
        ],
        recentExchange: [
          { role: 'user', content: 'hello', ts: '2026-05-27T00:00:01Z' },
        ],
      }
      const { record, warnings } = normalize(input)
      expect(record.conversationId).toBe('conv-x')
      expect(record.currentObjective).toBe('Ship continuity')
      expect(record.decisions).toHaveLength(1)
      expect(record.decisions[0].id).toBe('D-001')
      expect(record.recentExchange).toHaveLength(1)
      expect(warnings).toEqual([])
    })

    it('returns an empty record from null/undefined/non-object input', () => {
      const a = normalize(null)
      const b = normalize(undefined)
      const c = normalize('not an object')
      expect(a.record.schemaVersion).toBe(SCHEMA_VERSION)
      expect(b.record.schemaVersion).toBe(SCHEMA_VERSION)
      expect(c.record.schemaVersion).toBe(SCHEMA_VERSION)
      expect(a.warnings.length).toBeGreaterThan(0)
      expect(b.warnings.length).toBeGreaterThan(0)
      expect(c.warnings.length).toBeGreaterThan(0)
    })

    it('drops malformed entries from arrays without throwing', () => {
      const input = {
        conversationId: 'conv-y',
        decisions: [
          { id: 'D-001', text: 'ok', source: 'user', ts: '2026-05-27T00:00:00Z' },
          null,
          'not an object',
          { },
          { text: 'no id but ok body' },
        ],
        recentExchange: [
          { role: 'user', content: 'hi' },
          42,
        ],
      }
      const { record, warnings } = normalize(input)
      // Valid + entry-with-text survives; bare {} and primitives are dropped.
      expect(record.decisions.length).toBeGreaterThanOrEqual(1)
      expect(record.decisions.every((d: any) => typeof d.text === 'string' && d.text.length > 0)).toBe(true)
      expect(record.recentExchange.length).toBe(1)
      expect(warnings.length).toBeGreaterThan(0)
    })

    it('trims oversize string fields and emits warnings', () => {
      const huge = 'a'.repeat(CAP_STRING + 500)
      const hugeBody = 'b'.repeat(CAP_BODY + 1000)
      const input = {
        conversationId: 'conv-z',
        currentObjective: huge,
        decisions: [{ id: 'D-001', text: hugeBody, source: 'user', ts: '2026-05-27T00:00:00Z' }],
      }
      const { record, warnings } = normalize(input)
      expect(record.currentObjective.length).toBe(CAP_STRING)
      expect(record.decisions[0].text.length).toBe(CAP_BODY)
      expect(warnings.some((w: string) => w.includes('currentObjective'))).toBe(true)
      expect(warnings.some((w: string) => w.includes('decisions'))).toBe(true)
    })

    it('trims oversize arrays from the OLDEST entries first', () => {
      const decisions = []
      for (let i = 0; i < CAP_DECISIONS + 10; i++) {
        decisions.push({ id: `D-${i}`, text: `decision ${i}`, source: 'user', ts: `2026-05-27T00:00:${String(i).padStart(2, '0')}Z` })
      }
      const recentExchange = []
      for (let i = 0; i < CAP_RECENT_EXCHANGE + 8; i++) {
        recentExchange.push({ role: 'user', content: `msg ${i}`, ts: `2026-05-27T00:00:${String(i).padStart(2, '0')}Z` })
      }
      const compactSummaries = []
      for (let i = 0; i < CAP_COMPACT_SUMMARIES + 4; i++) {
        compactSummaries.push({ trigger: 'auto', engine: 'claude', summary: `compact ${i}`, ts: `2026-05-27T00:00:${String(i).padStart(2, '0')}Z` })
      }
      const { record, warnings } = normalize({ conversationId: 'c', decisions, recentExchange, compactSummaries })
      expect(record.decisions.length).toBe(CAP_DECISIONS)
      expect(record.decisions[0].text).toBe(`decision 10`) // first 10 dropped
      expect(record.recentExchange.length).toBe(CAP_RECENT_EXCHANGE)
      expect(record.recentExchange[0].content).toBe(`msg 8`)
      expect(record.compactSummaries.length).toBe(CAP_COMPACT_SUMMARIES)
      expect(record.compactSummaries[0].summary).toBe(`compact 4`)
      expect(warnings.length).toBeGreaterThanOrEqual(3)
    })

    it('trims total record size below CAP_TOTAL_BYTES', () => {
      // Build a record that, after per-field caps, is still larger than total cap.
      // 32 decisions × 4000 + 32 pendingActions × 4000 + 32 verification × 4000
      // + 16 recentExchange × 4000 ≈ 448 KB which exceeds the 256 KB total cap.
      const big = 'x'.repeat(CAP_BODY)
      const decisions = []
      for (let i = 0; i < CAP_DECISIONS; i++) {
        decisions.push({ id: `D-${i}`, text: big, source: 'user', ts: `2026-05-27T00:00:00Z` })
      }
      const pendingActions = []
      for (let i = 0; i < 32; i++) {
        pendingActions.push({ id: `A-${i}`, text: big, owner: 'agent', status: 'pending' })
      }
      const verification = []
      for (let i = 0; i < 32; i++) {
        verification.push({ command: big, status: 'passed', ts: '2026-05-27T00:00:00Z' })
      }
      const recentExchange = []
      for (let i = 0; i < 16; i++) {
        recentExchange.push({ role: 'user', content: big, ts: '2026-05-27T00:00:00Z' })
      }
      const { record, warnings } = normalize({
        conversationId: 'c', decisions, pendingActions, verification, recentExchange,
      })
      const size = Buffer.byteLength(JSON.stringify(record), 'utf8')
      expect(size).toBeLessThanOrEqual(CAP_TOTAL_BYTES)
      expect(warnings.some((w: string) => w.toLowerCase().includes('size'))).toBe(true)
    })

    it('coerces a missing schemaVersion to SCHEMA_VERSION', () => {
      const { record } = normalize({ conversationId: 'c' })
      expect(record.schemaVersion).toBe(SCHEMA_VERSION)
    })

    it('preserves engines list as a deduped subset of {claude,pi}', () => {
      const { record } = normalize({
        conversationId: 'c',
        engines: ['claude', 'claude', 'pi', 'gibberish', null],
      })
      expect(record.engines.sort()).toEqual(['claude', 'pi'])
    })

    it('normalizes filesTouched operations to a known subset', () => {
      const { record } = normalize({
        conversationId: 'c',
        filesTouched: [
          { path: '/a/b.ts', operations: ['read', 'edit', 'edit', 'bogus'], lastTouchedAt: '2026-05-27T00:00:00Z' },
        ],
      })
      expect(record.filesTouched).toHaveLength(1)
      expect(record.filesTouched[0].operations.sort()).toEqual(['edit', 'read'])
    })
  })

  // =========================================================================
  // IMPL-007: compactEvents[] lifecycle entries
  // =========================================================================

  describe('normalize() compactEvents (IMPL-007)', () => {
    it('preserves valid compactEvents entries with {phase, engine, trigger, ts}', () => {
      const input = {
        conversationId: 'conv-ce',
        compactEvents: [
          { phase: 'start', engine: 'pi', trigger: 'manual', ts: '2026-05-27T00:00:00Z' },
          { phase: 'end', engine: 'pi', trigger: 'manual', ts: '2026-05-27T00:00:01Z' },
          { phase: 'start', engine: 'claude', trigger: 'auto', ts: '2026-05-27T00:00:02Z' },
        ],
      }
      const { record, warnings } = normalize(input)
      expect(record.compactEvents).toHaveLength(3)
      expect(record.compactEvents[0]).toEqual({
        phase: 'start',
        engine: 'pi',
        trigger: 'manual',
        ts: '2026-05-27T00:00:00Z',
      })
      expect(record.compactEvents[2].engine).toBe('claude')
      expect(warnings).toEqual([])
    })

    it('drops compactEvents entries with invalid or missing phase/engine', () => {
      const input = {
        conversationId: 'conv-ce-bad',
        compactEvents: [
          { phase: 'start', engine: 'pi', trigger: 'auto', ts: '2026-05-27T00:00:00Z' },
          { phase: 'middle', engine: 'pi', ts: '2026-05-27T00:00:01Z' },        // invalid phase
          { phase: 'start', engine: 'gemini', ts: '2026-05-27T00:00:02Z' },     // invalid engine
          { phase: 'end' },                                                       // missing engine
          { engine: 'pi' },                                                       // missing phase
          null,
          42,
          'not an object',
          { phase: 'end', engine: 'claude', trigger: 'bogus', ts: '2026-05-27T00:00:03Z' }, // invalid trigger → 'unknown'
        ],
      }
      const { record, warnings } = normalize(input)
      // Two valid entries survive (start/pi/auto and end/claude with normalized trigger).
      expect(record.compactEvents).toHaveLength(2)
      // The valid-trigger entry preserves 'auto'.
      expect(record.compactEvents[0]).toEqual({
        phase: 'start',
        engine: 'pi',
        trigger: 'auto',
        ts: '2026-05-27T00:00:00Z',
      })
      // The invalid-trigger entry has trigger normalized to 'unknown'.
      expect(record.compactEvents[1]).toEqual({
        phase: 'end',
        engine: 'claude',
        trigger: 'unknown',
        ts: '2026-05-27T00:00:03Z',
      })
      expect(warnings.some((w: string) => w.includes('compactEvents'))).toBe(true)
    })

    it('caps compactEvents at CAP_COMPACT_EVENTS, trimming OLDEST first', () => {
      const compactEvents = []
      for (let i = 0; i < CAP_COMPACT_EVENTS + 5; i++) {
        compactEvents.push({
          phase: i % 2 === 0 ? 'start' : 'end',
          engine: 'pi',
          trigger: 'auto',
          ts: `2026-05-27T00:00:${String(i).padStart(2, '0')}Z`,
        })
      }
      const { record, warnings } = normalize({ conversationId: 'c', compactEvents })
      expect(record.compactEvents).toHaveLength(CAP_COMPACT_EVENTS)
      // First 5 dropped → first remaining ts is index 5.
      expect(record.compactEvents[0].ts).toBe(`2026-05-27T00:00:05Z`)
      expect(record.compactEvents[CAP_COMPACT_EVENTS - 1].ts).toBe(
        `2026-05-27T00:00:${String(CAP_COMPACT_EVENTS + 4).padStart(2, '0')}Z`,
      )
      expect(warnings.some((w: string) => w.includes('compactEvents'))).toBe(true)
    })

    it('defaults missing trigger to "unknown"', () => {
      const { record } = normalize({
        conversationId: 'c',
        compactEvents: [
          { phase: 'start', engine: 'pi' }, // no trigger
        ],
      })
      expect(record.compactEvents).toHaveLength(1)
      expect(record.compactEvents[0].trigger).toBe('unknown')
    })
  })
})
