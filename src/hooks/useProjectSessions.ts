/**
 * useProjectSessions — Paginated project session listing hook
 *
 * Provides enriched session data for the Project Dashboard Sessions tab:
 * - Paginated fetching with loadMore / hasMore
 * - Duration derivation from startedAt + lastActive
 * - Active session detection via sessionStore.activeRequests
 * - Fallback to recentSessions for brand-new sessions not yet in DB results
 */

'use client'

import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { useSessionStore } from '@/stores/sessionStore'
import type { SessionMetadata } from '@/stores/sessionStore'
import { getSessionsByProject, getProjectSessionCounts } from '@/lib/ipc/session'
import { logger } from '@/lib/logger'

// =============================================================================
// Constants
// =============================================================================

const PAGE_SIZE = 10

// =============================================================================
// Types
// =============================================================================

export interface EnrichedSession extends SessionMetadata {
  /** Derived duration string (e.g. "23m", "1h 15m", "2h") */
  durationLabel: string | null
  /** Whether this session is currently streaming */
  isActive: boolean
}

export interface ProjectSessionsData {
  sessions: EnrichedSession[]
  totalCount: number
  activeSession: EnrichedSession | null
  isLoading: boolean
  isLoadingMore: boolean
  hasMore: boolean
  loadMore: () => void
  refresh: () => void
}

// =============================================================================
// Duration helper (exported for testing)
// =============================================================================

export function deriveDuration(startedAt?: string, lastActive?: string): string | null {
  if (!startedAt || !lastActive) return null
  const ms = new Date(lastActive).getTime() - new Date(startedAt).getTime()
  if (ms < 0 || isNaN(ms)) return null
  if (ms < 60_000) return '<1m'
  const minutes = Math.round(ms / 60_000)
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  const remainingMins = minutes % 60
  return remainingMins > 0 ? `${hours}h ${remainingMins}m` : `${hours}h`
}

// =============================================================================
// Hook
// =============================================================================

export function useProjectSessions(projectId: string | null): ProjectSessionsData {
  const activeRequests = useSessionStore((s) => s.activeRequests)
  const recentSessions = useSessionStore((s) => s.recentSessions)

  const [rawSessions, setRawSessions] = useState<SessionMetadata[]>([])
  const [totalCount, setTotalCount] = useState(0)
  const [isLoading, setIsLoading] = useState(false)
  const [isLoadingMore, setIsLoadingMore] = useState(false)
  const [hasMore, setHasMore] = useState(false)

  // Use a ref for offset to avoid stale closures in loadMore
  const offsetRef = useRef(0)
  // Guard against double-fetches during loadMore
  const isLoadingMoreRef = useRef(false)

  // -------------------------------------------------------------------------
  // Initial fetch + re-fetch on projectId change
  // -------------------------------------------------------------------------

  useEffect(() => {
    if (!projectId) {
      setRawSessions([])
      setTotalCount(0)
      setHasMore(false)
      setIsLoading(false)
      offsetRef.current = 0
      return
    }

    let cancelled = false
    offsetRef.current = 0

    async function fetchData() {
      setIsLoading(true)

      try {
        const [sessions, counts] = await Promise.all([
          getSessionsByProject(projectId!, PAGE_SIZE, 0),
          getProjectSessionCounts(),
        ])

        if (cancelled) return

        setRawSessions(sessions)
        setHasMore(sessions.length >= PAGE_SIZE)
        offsetRef.current = sessions.length

        const projectCount = counts.find((c) => c.projectId === projectId)
        setTotalCount(projectCount?.sessionCount ?? sessions.length)
      } catch (err) {
        if (cancelled) return
        logger.error('[useProjectSessions] Failed to fetch data:', err)
      } finally {
        if (!cancelled) setIsLoading(false)
      }
    }

    fetchData()

    return () => {
      cancelled = true
    }
  }, [projectId])

  // -------------------------------------------------------------------------
  // Enrich sessions
  // -------------------------------------------------------------------------

  const enrichedSessions = useMemo<EnrichedSession[]>(() => {
    return rawSessions.map((session) => ({
      ...session,
      durationLabel: deriveDuration(session.startedAt, session.lastActive),
      isActive: activeRequests.get(session.conversationId) === true,
    }))
  }, [rawSessions, activeRequests])

  // -------------------------------------------------------------------------
  // Active session detection (with recentSessions fallback)
  // -------------------------------------------------------------------------

  const activeSession = useMemo<EnrichedSession | null>(() => {
    // First check fetched sessions
    const fromFetched = enrichedSessions.find((s) => s.isActive)
    if (fromFetched) return fromFetched

    // Fallback: check recentSessions for brand-new sessions not yet in the fetched list
    if (!projectId) return null
    const fromRecent = recentSessions.find(
      (s) =>
        s.projectId === projectId &&
        activeRequests.get(s.conversationId) === true
    )
    if (fromRecent) {
      return {
        ...fromRecent,
        durationLabel: deriveDuration(fromRecent.startedAt, fromRecent.lastActive),
        isActive: true,
      }
    }

    return null
  }, [enrichedSessions, recentSessions, projectId, activeRequests])

  // -------------------------------------------------------------------------
  // Load more (pagination)
  // -------------------------------------------------------------------------

  const loadMore = useCallback(() => {
    if (!projectId || !hasMore || isLoadingMoreRef.current) return

    isLoadingMoreRef.current = true
    setIsLoadingMore(true)

    const currentOffset = offsetRef.current

    getSessionsByProject(projectId, PAGE_SIZE, currentOffset)
      .then((nextPage) => {
        const newOffset = currentOffset + nextPage.length
        setRawSessions((prev) => [...prev, ...nextPage])
        setHasMore(newOffset < totalCount && nextPage.length >= PAGE_SIZE)
        offsetRef.current = newOffset
      })
      .catch((err) => {
        logger.error('[useProjectSessions] Failed to load more:', err)
      })
      .finally(() => {
        isLoadingMoreRef.current = false
        setIsLoadingMore(false)
      })
  }, [projectId, hasMore, totalCount])

  // -------------------------------------------------------------------------
  // Refresh
  // -------------------------------------------------------------------------

  const refresh = useCallback(() => {
    if (!projectId) return

    const capturedProjectId = projectId
    offsetRef.current = 0
    setIsLoading(true)

    Promise.all([
      getSessionsByProject(capturedProjectId, PAGE_SIZE, 0),
      getProjectSessionCounts(),
    ])
      .then(([sessions, counts]) => {
        if (capturedProjectId !== projectId) return // stale, discard
        setRawSessions(sessions)
        setHasMore(sessions.length >= PAGE_SIZE)
        offsetRef.current = sessions.length

        const projectCount = counts.find((c) => c.projectId === capturedProjectId)
        setTotalCount(projectCount?.sessionCount ?? sessions.length)
      })
      .catch((err) => {
        logger.error('[useProjectSessions] Failed to refresh:', err)
      })
      .finally(() => {
        setIsLoading(false)
      })
  }, [projectId])

  // -------------------------------------------------------------------------
  // Return
  // -------------------------------------------------------------------------

  return {
    sessions: enrichedSessions,
    totalCount,
    activeSession,
    isLoading,
    isLoadingMore,
    hasMore,
    loadMore,
    refresh,
  }
}
