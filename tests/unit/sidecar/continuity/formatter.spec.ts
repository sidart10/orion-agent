/**
 * Continuity Formatter Tests (IMPL-001)
 *
 * Covers:
 * - formatContinuityPrompt returns '' for empty records.
 * - 'claude-stale-session' and 'claude-session-start' modes use XML-ish tagging.
 * - 'pi-cross-engine' mode uses plain-text bulleted layout.
 * - Output is bounded by FORMATTER_OUTPUT_CAP_BYTES; oversize trims oldest entries.
 * - Each mode surfaces the required durable-state fields when populated.
 *
 * IMPL-006 (2026-05-27): adds `isEmptyContinuity` public-export tests. The
 * helper was previously duplicated in `conversation-context.mjs` (IMPL-004)
 * and `lifecycle-hooks.mjs` (IMPL-005); IMPL-006 factored it out and both
 * consumers now import from here.
 */

import { describe, it, expect } from 'vitest'

import {
  formatContinuityPrompt,
  FORMATTER_OUTPUT_CAP_BYTES,
  isEmptyContinuity,
} from '../../../../src-tauri/sidecar/continuity/formatter.mjs'
import { emptyRecord } from '../../../../src-tauri/sidecar/continuity/schema.mjs'

function fullRecord() {
  const r = emptyRecord('conv-1')
  r.currentObjective = 'Ship harness-grade continuity.'
  r.userDirectives = ['Be terse', 'Do not break old APIs']
  r.decisions = [
    { id: 'D-001', text: 'Use file-backed continuity', source: 'user', ts: '2026-05-27T00:00:00Z' },
    { id: 'D-002', text: 'Atomic rename writes', source: 'assistant', ts: '2026-05-27T00:00:10Z' },
  ]
  r.filesTouched = [
    { path: '/repo/src/a.ts', operations: ['read', 'edit'], lastTouchedAt: '2026-05-27T00:00:01Z' },
  ]
  r.artifacts = [
    { path: 'thoughts/x.md', kind: 'doc', status: 'verified' },
  ]
  r.pendingActions = [
    { id: 'A-1', text: 'Wire deleteContinuity', owner: 'agent', status: 'pending' },
  ]
  r.openQuestions = [
    { id: 'Q-1', text: 'Should subagents inherit retention?', blocking: false },
  ]
  r.verification = [
    { command: 'npx vitest run tests/unit/sidecar/continuity', status: 'passed', ts: '2026-05-27T00:00:30Z' },
  ]
  r.compactSummaries = [
    { trigger: 'auto', engine: 'claude', summary: 'Compacted at turn 12', ts: '2026-05-27T00:00:20Z' },
  ]
  r.recentExchange = [
    { role: 'user', content: 'Please continue', ts: '2026-05-27T00:00:40Z' },
    { role: 'assistant', content: 'On it.', ts: '2026-05-27T00:00:41Z' },
  ]
  return r
}

describe('continuity formatter', () => {
  it('returns empty string for an empty record', () => {
    const r = emptyRecord('c')
    expect(formatContinuityPrompt(r, { mode: 'claude-stale-session' })).toBe('')
    expect(formatContinuityPrompt(r, { mode: 'pi-cross-engine' })).toBe('')
    expect(formatContinuityPrompt(r, { mode: 'claude-session-start' })).toBe('')
  })

  it('returns empty string for null record', () => {
    expect(formatContinuityPrompt(null as any, { mode: 'claude-stale-session' })).toBe('')
  })

  it('claude-stale-session uses XML-ish tagging', () => {
    const out = formatContinuityPrompt(fullRecord(), { mode: 'claude-stale-session' })
    expect(out).toContain('<continuity')
    expect(out).toContain('</continuity>')
    expect(out).toContain('<objective>')
    expect(out).toContain('Ship harness-grade continuity.')
    expect(out).toContain('<decisions>')
    expect(out).toContain('D-001')
    expect(out).toContain('<files_touched>')
    expect(out).toContain('/repo/src/a.ts')
    expect(out).toContain('<pending_actions>')
    expect(out).toContain('Wire deleteContinuity')
    expect(out).toContain('<open_questions>')
    expect(out).toContain('Should subagents inherit retention')
    expect(out).toContain('<verification>')
    expect(out).toContain('<compact_summaries>')
    expect(out).toContain('Compacted at turn 12')
    expect(out).toContain('<recent_exchange>')
  })

  it('claude-session-start uses XML-ish tagging', () => {
    const out = formatContinuityPrompt(fullRecord(), { mode: 'claude-session-start' })
    expect(out).toContain('<continuity')
    expect(out).toContain('</continuity>')
    expect(out).toContain('<objective>')
  })

  it('pi-cross-engine uses plain-text bulleted layout', () => {
    const out = formatContinuityPrompt(fullRecord(), { mode: 'pi-cross-engine' })
    // No XML tags
    expect(out).not.toContain('<continuity')
    expect(out).not.toContain('</continuity>')
    expect(out).toMatch(/Previous/i)
    expect(out).toContain('Ship harness-grade continuity.')
    // Bulleted layout uses '-' or '*' or '•'
    expect(/[-*•]\s/.test(out)).toBe(true)
    // Surfaces structured fields
    expect(out).toContain('D-001')
    expect(out).toContain('Wire deleteContinuity')
    expect(out).toContain('Should subagents inherit retention')
  })

  it('output never exceeds FORMATTER_OUTPUT_CAP_BYTES', () => {
    // Build a record well over the cap by stuffing recentExchange with long content.
    const r = emptyRecord('big')
    r.currentObjective = 'Big objective'
    for (let i = 0; i < 200; i++) {
      r.recentExchange.push({
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: 'x'.repeat(2000),
        ts: `2026-05-27T00:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}Z`,
      })
    }
    for (const mode of ['claude-stale-session', 'claude-session-start', 'pi-cross-engine'] as const) {
      const out = formatContinuityPrompt(r, { mode })
      expect(Buffer.byteLength(out, 'utf8')).toBeLessThanOrEqual(FORMATTER_OUTPUT_CAP_BYTES)
    }
  })

  it('defaults to claude-stale-session mode when mode is unknown', () => {
    const out = formatContinuityPrompt(fullRecord(), { mode: 'whatever' as any })
    expect(out).toContain('<continuity')
  })
})

// ---------------------------------------------------------------------------
// IMPL-006: isEmptyContinuity public export
// ---------------------------------------------------------------------------
describe('isEmptyContinuity (IMPL-006 factored helper)', () => {
  it('returns true for an empty record (just emptyRecord())', () => {
    expect(isEmptyContinuity(emptyRecord('conv-1'))).toBe(true)
  })

  it('returns false for a record with a single decision', () => {
    const r = emptyRecord('conv-2')
    r.decisions = [
      {
        id: 'D-1',
        text: 'Use file-backed continuity',
        source: 'user',
        ts: '2026-05-27T00:00:00Z',
      },
    ]
    expect(isEmptyContinuity(r)).toBe(false)
  })

  it('returns true for a record with only engines/metadata populated (no narrative state)', () => {
    // Engines is metadata that records which engines produced patches; it is
    // NOT user-facing content. A record carrying only engines should be
    // treated as effectively empty so the formatter never emits the wrapper.
    const r = emptyRecord('conv-3')
    // emptyRecord doesn't set engines by default — give it a value but no
    // other structured fields.
    ;(r as any).engines = ['claude', 'pi']
    expect(isEmptyContinuity(r)).toBe(true)
  })

  it('returns true for null / undefined / non-object inputs', () => {
    expect(isEmptyContinuity(null as any)).toBe(true)
    expect(isEmptyContinuity(undefined as any)).toBe(true)
    expect(isEmptyContinuity('not a record' as any)).toBe(true)
    expect(isEmptyContinuity(42 as any)).toBe(true)
  })

  it('returns false for a record with currentObjective only', () => {
    const r = emptyRecord('conv-4')
    r.currentObjective = 'Ship IMPL-006'
    expect(isEmptyContinuity(r)).toBe(false)
  })

  it('aligns with formatContinuityPrompt gating — true ⇔ empty output', () => {
    // The formatter uses the same predicate to decide whether to emit ''.
    // This lock-step assertion guarantees the two paths stay in agreement.
    const emptyR = emptyRecord('conv-5')
    expect(isEmptyContinuity(emptyR)).toBe(true)
    expect(formatContinuityPrompt(emptyR, { mode: 'claude-stale-session' })).toBe('')
    expect(formatContinuityPrompt(emptyR, { mode: 'claude-session-start' })).toBe('')
    expect(formatContinuityPrompt(emptyR, { mode: 'pi-cross-engine' })).toBe('')

    const populatedR = emptyRecord('conv-6')
    populatedR.userDirectives = ['Always read CLAUDE.md']
    expect(isEmptyContinuity(populatedR)).toBe(false)
    expect(formatContinuityPrompt(populatedR, { mode: 'claude-stale-session' })).not.toBe('')
  })
})
