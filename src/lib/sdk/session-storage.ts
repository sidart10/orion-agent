/**
 * Session Storage - Warm Tier (localStorage wrapper)
 * Phase 2: Concurrent Sessions - Task 2.0
 *
 * Provides localStorage-based storage for serialized session state.
 * Used by SessionManager for the "warm" tier (quick restore ~50ms).
 *
 * Design rationale:
 * - localStorage is simpler than adding Rust IPC commands
 * - Sufficient for warm tier (~5KB per session)
 * - Cold tier uses existing SQLite (no new infrastructure)
 *
 * Storage key: 'orion_warm_sessions'
 * Format: { [sessionId]: SerializedSessionState }
 */

import type { ChatMessage } from '@/machines/streamingMachine'
import type { ActivityItem } from '@/components/chat/activity-types'
import { logger } from '@/lib/logger'

/**
 * Serialized session state for warm tier storage
 */
export interface SerializedSessionState {
  sessionId: string
  conversationId: string
  /** Compat serializer key (Spec 7 B4): carries the RUNTIME session id —
   *  the name is frozen so existing saved states keep restoring. */
  sdkSessionId: string | null
  messages: ChatMessage[]
  machineSnapshot: string // JSON string of XState persisted state
  pendingUserMessage: ChatMessage | null
  lastAccessTime: number
  serializedAt: number
  /** Activity stream for timeline UI (optional for backward compat with existing sessions) */
  activityStream?: ActivityItem[]
}

/** Storage key for warm tier sessions */
const WARM_STORAGE_KEY = 'orion_warm_sessions'

/**
 * Get the localStorage instance (allows for testing with mocks)
 */
function getStorage(): Storage {
  return globalThis.localStorage
}

/**
 * Save a serialized session to warm tier storage
 */
export function saveWarmSession(state: SerializedSessionState): boolean {
  try {
    const existing = getWarmSessions()
    existing[state.sessionId] = state
    getStorage().setItem(WARM_STORAGE_KEY, JSON.stringify(existing))
    return true
  } catch (err) {
    // Handle quota exceeded or other localStorage errors
    if (process.env.NODE_ENV !== 'production') {
      logger.warn('[SessionStorage] Failed to save warm session:', err)
    }
    return false
  }
}

/**
 * Get a serialized session from warm tier by sessionId
 * Returns null if not found or on error
 */
export function getWarmSession(sessionId: string): SerializedSessionState | null {
  try {
    const sessions = getWarmSessions()
    return sessions[sessionId] ?? null
  } catch {
    return null
  }
}

/**
 * Get all warm tier sessions as a record
 * Returns empty object on error
 */
export function getWarmSessions(): Record<string, SerializedSessionState> {
  try {
    const raw = getStorage().getItem(WARM_STORAGE_KEY)
    if (!raw) return {}
    return JSON.parse(raw)
  } catch {
    return {}
  }
}

/**
 * Delete a session from warm tier storage
 */
export function deleteWarmSession(sessionId: string): void {
  try {
    const existing = getWarmSessions()
    delete existing[sessionId]
    getStorage().setItem(WARM_STORAGE_KEY, JSON.stringify(existing))
  } catch {
    // Ignore errors - deletion is best-effort
  }
}

/**
 * Clear all warm tier sessions (emergency cleanup)
 */
export function clearWarmTier(): void {
  try {
    getStorage().setItem(WARM_STORAGE_KEY, JSON.stringify({}))
  } catch {
    // Ignore errors
  }
}

/**
 * Get count of warm tier sessions
 */
export function getWarmSessionCount(): number {
  try {
    const sessions = getWarmSessions()
    return Object.keys(sessions).length
  } catch {
    return 0
  }
}

/**
 * Get approximate storage size in bytes
 * Used for monitoring warm tier capacity
 */
export function getWarmStorageSizeBytes(): number {
  try {
    const raw = getStorage().getItem(WARM_STORAGE_KEY)
    if (!raw) return 0
    // UTF-16 encoding: 2 bytes per character
    return raw.length * 2
  } catch {
    return 0
  }
}
