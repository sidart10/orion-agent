'use client'

/**
 * ActiveSessionStrip
 *
 * Thin persistent indicator between project header and tab bar.
 * Appears when a session is actively streaming for the current project.
 * Detection: cross-references activeRequests with recentSessions filtered by
 * projectId.
 */

import { useMemo } from 'react'
import { useSessionStore } from '@/stores/sessionStore'
import { ArrowRight } from 'lucide-react'

interface ActiveSessionStripProps {
  projectId: string
  onNavigateToSession: (sessionId: string) => void
}

export function ActiveSessionStrip({
  projectId,
  onNavigateToSession,
}: ActiveSessionStripProps) {
  const recentSessions = useSessionStore((s) => s.recentSessions)
  const activeRequests = useSessionStore((s) => s.activeRequests)

  const activeProjectSession = useMemo(() => {
    return (
      (recentSessions ?? []).find(
        (s) => s.projectId === projectId && activeRequests.has(s.conversationId)
      ) ?? null
    )
  }, [recentSessions, activeRequests, projectId])

  if (!activeProjectSession) return null

  return (
    <div className="flex items-center justify-between h-11 px-4 bg-orion-gold/[0.03] border-y border-orion-gold/15">
      <div className="flex items-center gap-3">
        {/* Breathing gold dot */}
        <span className="w-1.5 h-1.5 bg-orion-gold animate-pulse" />
        {/* Session title */}
        <span className="text-[13px] text-orion-fg truncate">
          {activeProjectSession.title || activeProjectSession.displayName}
        </span>
        {/* "Running" badge */}
        <span className="text-xs font-semibold text-orion-gold">Running</span>
        {/* Message count */}
        <span className="text-xs text-orion-fg-muted">
          &middot; {activeProjectSession.messageCount} msgs
        </span>
      </div>
      {/* Navigate arrow */}
      <button
        onClick={() => onNavigateToSession(activeProjectSession.id)}
        className="text-orion-gold hover:text-orion-gold/80 transition-colors p-1"
        aria-label="Go to active session"
      >
        <ArrowRight className="w-4 h-4" />
      </button>
    </div>
  )
}
