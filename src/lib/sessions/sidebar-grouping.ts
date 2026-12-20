import type { SessionMetadata } from '@/stores/sessionStore'

export interface SidebarSessionGroups {
  /** Project-attached sessions, bucketed by `projectId`. */
  byProjectId: Map<string, SessionMetadata[]>
  /** Sessions with no `projectId` — the "Recent" list. */
  adhoc: SessionMetadata[]
}

/**
 * Single-pass partition of `recentSessions` into per-project buckets and the
 * ad-hoc (project-less) list.
 *
 * This is the single source of truth for the sidebar's grouping predicate.
 * Previously the same partition lived as two opposite inline `.filter()` calls
 * — `s.projectId === id` in ProjectsSection and `!s.projectId` in
 * SessionSelector — which had to stay mutually-exclusive-and-exhaustive by
 * convention and recomputed `O(projects × sessions)` per render. Centralizing
 * it here makes the partition exhaustive by construction, `O(sessions)` once,
 * and unit-testable. Consumers wrap this in `useMemo([recentSessions])`, then a
 * project bucket is an `O(1)` `Map.get`. See review SYS-3 / SYS-4 / perf-002 /
 * arch-003.
 *
 * Archive filtering is intentionally NOT applied here — it is transient local
 * UI state (the 10s undo window), not derivable from `recentSessions`, so each
 * consumer applies its own archive filter after grouping.
 */
export function selectSidebarSessions(
  sessions: SessionMetadata[] | undefined | null,
): SidebarSessionGroups {
  const byProjectId = new Map<string, SessionMetadata[]>()
  const adhoc: SessionMetadata[] = []

  // Zero-message sessions are junk in the sidebar: pre-2026-06-10 every
  // "New Session" click INSERTed a DB row immediately, so vaults accumulated
  // dozens of empty "Session at HH:MM" ghosts. Hide them. The one exception
  // is `ephemeral === false` — a session promoted THIS run (persisted on
  // first delta) whose in-memory messageCount hasn't been refreshed yet.
  const visible = (sessions ?? []).filter(
    (s) => (s.messageCount ?? 0) > 0 || s.ephemeral === false,
  )

  for (const session of visible) {
    if (session.projectId) {
      const bucket = byProjectId.get(session.projectId)
      if (bucket) {
        bucket.push(session)
      } else {
        byProjectId.set(session.projectId, [session])
      }
    } else {
      adhoc.push(session)
    }
  }

  return { byProjectId, adhoc }
}
