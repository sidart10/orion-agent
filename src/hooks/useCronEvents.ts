/**
 * useCronEvents
 *
 * Subscribes to Tauri 'orion://cron/update' events and routes them
 * to the appropriate cronStore handlers for real-time state updates.
 *
 * Mount this hook once at the app level (e.g., Settings page or AppShell)
 * alongside any component that uses useCronStore.
 *
 * @example
 * ```tsx
 * function AutomationsPage() {
 *   useCronEvents()
 *   const jobs = useCronStore((s) => s.filteredJobs())
 *   return <JobList jobs={jobs} />
 * }
 * ```
 *
 * @see src/stores/cronStore.ts — store with event handlers
 */

import { useEffect, useRef } from 'react'
import { useCronStore, type CronUpdateEventPayload } from '@/stores/cronStore'
import { logger } from '@/lib/logger'

const CRON_JOB_EVENT_ALIASES: Record<string, CronUpdateEventPayload['type']> = {
  cronJobStarted: 'jobStarted',
  cronJobCompleted: 'jobCompleted',
  cronJobFailed: 'jobFailed',
  cronJobAutoDisabled: 'jobAutoDisabled',
}

const CRON_STORE_EVENT_TYPES = new Set<string>([
  'jobStarted',
  'jobCompleted',
  'jobFailed',
  'jobAutoDisabled',
])

const CRON_SIDE_CHANNEL_EVENT_TYPES = new Set<string>([
  'cronRunEvent',
  'cronServiceFailed',
  'cronServiceReady',
  'cronServiceRestarted',
  'consolidationComplete',
  'enrichmentComplete',
  'heartbeatAlert',
  'heartbeatCompleted',
  'heartbeatError',
  'heartbeatFilesModified',
  'heartbeatStatus',
  'memoryFileDeleted',
  'memoryIndexError',
  'memoryIndexStarted',
  'memoryScanCompleted',
  'paraReconcileCompleted',
  'paraSync',
  'sessionLogWritten',
])

export function normalizeCronUpdateEventPayload(
  payload: unknown,
): CronUpdateEventPayload | null {
  if (!payload || typeof payload !== 'object') return null

  const eventPayload = payload as { type?: unknown }
  if (typeof eventPayload.type !== 'string') return null

  const type = CRON_JOB_EVENT_ALIASES[eventPayload.type] ?? eventPayload.type
  if (!CRON_STORE_EVENT_TYPES.has(type)) return null

  return {
    ...(payload as Record<string, unknown>),
    type,
  } as CronUpdateEventPayload
}

export function isKnownCronSideChannelEvent(type: string): boolean {
  return CRON_SIDE_CHANNEL_EVENT_TYPES.has(type)
}

export function useCronEvents(): void {
  // Use a ref for the store actions so we don't re-subscribe on every render
  const storeRef = useRef(useCronStore.getState())
  useEffect(() => {
    // Keep the ref current without re-running the effect
    const unsub = useCronStore.subscribe((state) => {
      storeRef.current = state
    })
    return unsub
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') return

    let unlisten: (() => void) | undefined

    async function subscribe() {
      try {
        const { listen } = await import('@tauri-apps/api/event')
        unlisten = await listen<unknown>('orion://cron/update', (event) => {
          const payload = event.payload
          if (!payload || typeof payload !== 'object') return

          const rawType = (payload as { type?: unknown }).type
          if (typeof rawType !== 'string') return

          const normalized = normalizeCronUpdateEventPayload(payload)
          if (!normalized) {
            if (!isKnownCronSideChannelEvent(rawType)) {
              logger.warn('Unknown cron event type:', rawType)
            }
            return
          }

          const store = storeRef.current
          switch (normalized.type) {
            case 'jobStarted':
              store.handleJobStarted(normalized)
              break
            case 'jobCompleted':
              store.handleJobCompleted(normalized)
              break
            case 'jobFailed':
              store.handleJobFailed(normalized)
              break
            case 'jobAutoDisabled':
              store.handleJobAutoDisabled(normalized)
              break
            default:
              logger.warn('Unknown cron event type:', normalized.type)
          }
        })
      } catch (err) {
        // Not in Tauri environment (SSR or testing)
        logger.warn('Could not subscribe to cron events:', err)
      }
    }

    subscribe()

    return () => {
      unlisten?.()
    }
  }, [])
}
