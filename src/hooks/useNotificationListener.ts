/**
 * useNotificationListener
 * Phase 3: Listen for SDK Notification events forwarded from sidecar.
 * Also listens for PostCompact context summary events and persists to DB.
 * Shows toast notifications via sonner.
 *
 * ISS-20260419-013: also listens for the synthetic SIDECAR_CRASHED error
 * event to reset module-level state in tauri-event-handlers (Maps that
 * would otherwise leak across sidecar restarts over hours of uptime).
 */
import { useEffect } from 'react'
import { listen } from '@tauri-apps/api/event'
import { toast } from 'sonner'
import { updateContextSummary, type ContextSummaryPayload } from '@/lib/ipc/session'
import { useSessionStore } from '@/stores/sessionStore'
import { _resetAutoAssignState } from '@/lib/sdk/streaming-session/tauri-event-handlers'
import { logger } from '@/lib/logger'

interface NotificationPayload {
  // Optional for backward compat with any in-flight payload that pre-dates
  // the ISS-20260419-011 fix. New payloads always include conversationId.
  conversationId?: string
  requestId: string
  title: string
  message: string
  notificationType: string
}

interface SessionErrorPayload {
  conversationId: string
  requestId: string
  code: string
  message: string
  recoverable?: boolean
}

export function useNotificationListener() {
  // Notification events → toast
  // ISS-20260419-011: filter by active conversation to prevent cross-session
  // toast leakage in multi-window/multi-session use. Read sessionStore at
  // event time (not via hook subscription) so the listener doesn't re-subscribe
  // on every active-session change.
  useEffect(() => {
    const unlistenPromise = listen<NotificationPayload>('orion://notification', (event) => {
      const { conversationId, title, message, notificationType } = event.payload

      // If the payload is scoped to a conversation and it doesn't match the
      // active session, skip the toast. Notifications without a conversationId
      // (e.g. global sidecar lifecycle events) always pass through.
      if (conversationId) {
        const activeId = useSessionStore.getState().activeSession?.conversationId
        if (activeId && conversationId !== activeId) return
      }

      switch (notificationType) {
        case 'error':
          toast.error(message, { description: title !== 'Orion' ? title : undefined })
          break
        case 'warning':
          toast.warning(message, { description: title !== 'Orion' ? title : undefined })
          break
        default:
          toast.info(message, { description: title !== 'Orion' ? title : undefined })
          break
      }
    })

    return () => { unlistenPromise.then(fn => fn()) }
  }, [])

  // PostCompact context summary → DB persistence
  //
  // IMPL-009 (WFS-harness-grade-continuity-2026-05-27): the payload may carry
  // an OPTIONAL `continuity` structured snapshot alongside `summary`. The
  // destructure intentionally ignores `continuity` — today's contract stays
  // `updateContextSummary(conversationId, summary)`, and rendering of the
  // structured snapshot is gated on a future task (post-mockup-approval). The
  // listener tolerates the field's presence OR absence (back-compat with both
  // old and new sidecars).
  useEffect(() => {
    const unlistenPromise = listen<ContextSummaryPayload>('context-summary-updated', (event) => {
      const { conversationId, summary /* , continuity */ } = event.payload
      if (conversationId && summary) {
        updateContextSummary(conversationId, summary).catch(() => {
          // Non-critical — summary will be regenerated on next compact
        })
      }
    })

    return () => { unlistenPromise.then(fn => fn()) }
  }, [])

  // ISS-20260419-013: sidecar lifecycle reset.
  // Synthetic SIDECAR_CRASHED is emitted on `orion://session/error` per
  // active conversation when the sidecar process exits unexpectedly. The
  // crash invalidates any pendingProjectAssignments / activeFallbackListeners
  // / promotingSessions stored in tauri-event-handlers' module scope —
  // those Maps refer to PIDs and conversation states held by the dead
  // sidecar. After a crash, the next user message spawns a fresh sidecar;
  // resetting the Maps now prevents slow accumulation across hours of
  // multi-restart uptime. We dedupe within a 1s window because the same
  // crash fires one event per active conversation.
  useEffect(() => {
    let lastResetAt = 0
    const unlistenPromise = listen<SessionErrorPayload>('orion://session/error', (event) => {
      if (event.payload?.code !== 'SIDECAR_CRASHED') return
      const now = Date.now()
      if (now - lastResetAt < 1000) return
      lastResetAt = now
      logger.warn('[lifecycle] SIDECAR_CRASHED — resetting module-level auto-assign state')
      _resetAutoAssignState()
    })

    return () => { unlistenPromise.then(fn => fn()) }
  }, [])
}
