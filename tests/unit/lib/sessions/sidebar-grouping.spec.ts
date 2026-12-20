import { describe, it, expect } from 'vitest'
import { selectSidebarSessions } from '@/lib/sessions/sidebar-grouping'
import type { SessionMetadata } from '@/stores/sessionStore'

function s(
  id: string,
  projectId?: string,
  overrides: Partial<SessionMetadata> = {},
): SessionMetadata {
  return {
    id,
    conversationId: `conv_${id}`,
    displayName: id,
    type: projectId ? 'project' : 'adhoc',
    lastActive: '2026-06-02T00:00:00Z',
    // Non-zero by default: zero-message sessions are junk and filtered out
    // (see the visibility filter in selectSidebarSessions).
    messageCount: 1,
    ...(projectId ? { projectId } : {}),
    ...overrides,
  }
}

describe('selectSidebarSessions', () => {
  it('partitions ad-hoc vs project-attached exhaustively in one pass', () => {
    const sessions = [s('a'), s('b', 'p1'), s('c', 'p1'), s('d', 'p2'), s('e')]
    const { byProjectId, adhoc } = selectSidebarSessions(sessions)

    expect(adhoc.map((x) => x.id)).toEqual(['a', 'e'])
    expect(byProjectId.get('p1')?.map((x) => x.id)).toEqual(['b', 'c'])
    expect(byProjectId.get('p2')?.map((x) => x.id)).toEqual(['d'])

    // Exhaustive: every input lands in exactly one bucket (no drops, no dups).
    const grouped = [...byProjectId.values()].reduce((n, bucket) => n + bucket.length, 0)
    expect(adhoc.length + grouped).toBe(sessions.length)
  })

  it('preserves input order within each bucket', () => {
    const { byProjectId } = selectSidebarSessions([s('b', 'p1'), s('a', 'p1')])
    expect(byProjectId.get('p1')?.map((x) => x.id)).toEqual(['b', 'a'])
  })

  it('handles null / undefined / empty input', () => {
    for (const input of [null, undefined, []] as const) {
      const { byProjectId, adhoc } = selectSidebarSessions(input)
      expect(adhoc).toEqual([])
      expect(byProjectId.size).toBe(0)
    }
  })

  it('hides zero-message junk sessions but keeps freshly-promoted ones', () => {
    const sessions = [
      s('real'), // messageCount 1 → visible
      s('ghost', undefined, { messageCount: 0 }), // historical junk → hidden
      s('promoted', undefined, { messageCount: 0, ephemeral: false }), // promoted this run → visible
      s('proj-ghost', 'p1', { messageCount: 0 }), // project junk → hidden
    ]
    const { byProjectId, adhoc } = selectSidebarSessions(sessions)
    expect(adhoc.map((x) => x.id)).toEqual(['real', 'promoted'])
    expect(byProjectId.size).toBe(0)
  })
})
