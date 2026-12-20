'use client'

/**
 * agentInterruptStore — acknowledgement / dismissal state for AgentInterruptStack.
 *
 * TASK-006 (chat-v3 chunk-2 agent-interrupts). The interrupt cards are app-DERIVED
 * (cron failures live on cronStore, low balance on billingStore) but NOT
 * app-INITIATED: this store adds NO poll, toast, or push. It only records which
 * cards the user has dismissed so a card shows at most once until the underlying
 * state changes (a new failed cron run, or a new threshold/day for credits).
 *
 * AI-WITH-YOU: dismiss is a user-owned action; nothing here surfaces a card.
 *
 * Keys:
 *   cron   -> `${jobId}:${lastRunAt}`        (re-shows when a NEW run fails)
 *   credit -> `${thresholdBucket}:${YYYY-MM-DD}` (re-shows once per threshold per day)
 *
 * Persisted to localStorage so a dismissed card does not reappear on reload.
 */

import { create } from 'zustand'

const STORAGE_KEY = 'orion.agentInterrupts.dismissed.v1'

interface DismissedState {
  cron: Record<string, true>
  credit: Record<string, true>
}

function load(): DismissedState {
  if (typeof window === 'undefined') return { cron: {}, credit: {} }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return { cron: {}, credit: {} }
    const parsed = JSON.parse(raw) as Partial<DismissedState>
    return { cron: parsed.cron ?? {}, credit: parsed.credit ?? {} }
  } catch {
    return { cron: {}, credit: {} }
  }
}

function persist(state: DismissedState): void {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    // localStorage unavailable (private mode / quota) — in-memory dismissal still works for the session
  }
}

interface AgentInterruptStore {
  dismissed: DismissedState
  dismissCron: (key: string) => void
  dismissCredit: (key: string) => void
}

export const useAgentInterruptStore = create<AgentInterruptStore>((set) => ({
  dismissed: load(),
  dismissCron: (key) =>
    set((s) => {
      const next: DismissedState = { ...s.dismissed, cron: { ...s.dismissed.cron, [key]: true } }
      persist(next)
      return { dismissed: next }
    }),
  dismissCredit: (key) =>
    set((s) => {
      const next: DismissedState = { ...s.dismissed, credit: { ...s.dismissed.credit, [key]: true } }
      persist(next)
      return { dismissed: next }
    }),
}))
