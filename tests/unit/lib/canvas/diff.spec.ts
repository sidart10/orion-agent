/**
 * Canvas diff helper (Track C3) — unit tests for the shared line-diff.
 *
 * Covers computeLineDiff (added/removed/unchanged classification),
 * computeNumberedDiff (1-based per-side line numbers), and computeDiffStats
 * (the `+N -M` provenance summary).
 */

import { describe, it, expect } from 'vitest'
import {
  computeLineDiff,
  computeNumberedDiff,
  computeDiffStats,
} from '@/lib/canvas/diff'

describe('computeLineDiff', () => {
  it('marks every line added when the before side is empty (new file)', () => {
    expect(computeLineDiff('', 'a\nb')).toEqual([
      { kind: 'added', text: 'a' },
      { kind: 'added', text: 'b' },
    ])
  })

  it('keeps a shared prefix unchanged and marks the middle add/remove', () => {
    expect(computeLineDiff('a\nold\nc', 'a\nnew\nc')).toEqual([
      { kind: 'unchanged', text: 'a' },
      { kind: 'removed', text: 'old' },
      { kind: 'added', text: 'new' },
      { kind: 'unchanged', text: 'c' },
    ])
  })

  it('returns no rows for an empty -> empty diff', () => {
    expect(computeLineDiff('', '')).toEqual([])
  })
})

describe('computeNumberedDiff', () => {
  it('numbers unchanged rows on both sides', () => {
    const rows = computeNumberedDiff('a\nb', 'a\nb')
    expect(rows).toEqual([
      { kind: 'unchanged', text: 'a', beforeLineNo: 1, afterLineNo: 1 },
      { kind: 'unchanged', text: 'b', beforeLineNo: 2, afterLineNo: 2 },
    ])
  })

  it('removed rows advance only the before side; added only the after side', () => {
    const rows = computeNumberedDiff('a\nold\nc', 'a\nnew\nc')
    expect(rows).toEqual([
      { kind: 'unchanged', text: 'a', beforeLineNo: 1, afterLineNo: 1 },
      { kind: 'removed', text: 'old', beforeLineNo: 2, afterLineNo: null },
      { kind: 'added', text: 'new', beforeLineNo: null, afterLineNo: 2 },
      { kind: 'unchanged', text: 'c', beforeLineNo: 3, afterLineNo: 3 },
    ])
  })
})

describe('computeDiffStats', () => {
  it('counts added and removed rows', () => {
    const rows = computeLineDiff('a\nold\nc', 'a\nnew\nextra\nc')
    expect(computeDiffStats(rows)).toEqual({ added: 2, removed: 1 })
  })

  it('reports a new file as all-added', () => {
    expect(computeDiffStats(computeLineDiff('', 'x\ny\nz'))).toEqual({
      added: 3,
      removed: 0,
    })
  })
})
