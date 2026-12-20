/**
 * Session Types
 * Extracted from streamingMachine.ts (TD-007)
 */

export interface SessionInfo {
  id: string
  costUsd: number
  tokenCount: number
  durationMs: number
  stopReason: string
}
