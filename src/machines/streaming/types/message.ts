/**
 * Message Types
 * Extracted from streamingMachine.ts (TD-007)
 *
 * Core message and tool use type definitions for the streaming state machine.
 */

import type { ActivityItem } from '@/components/chat/activity-types'
import type { ContentBlockParam } from '@/lib/sdk/content-blocks'

// =============================================================================
// Queued Message Types (Message Queue Feature)
// =============================================================================

export interface QueuedMessage {
  id: string       // "queued_" + unique suffix
  content: string  // The message text
  timestamp: number // Date.now()
  contentBlocks?: ContentBlockParam[]  // Preserve attachments through queue
}

// =============================================================================
// Tool Use Types
// =============================================================================

export interface ToolUse {
  id: string
  name: string
  input: unknown
  result?: unknown
  isError?: boolean
  status: 'pending' | 'running' | 'complete' | 'error' | 'cancelled' | 'awaitingPermission'
}

// =============================================================================
// Chat Message Types
// =============================================================================

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  timestamp: number
  isStreaming?: boolean
  /** Whether the assistant is currently thinking */
  isThinking?: boolean
  /** Current thinking content */
  thinkingContent?: string
  /** Tool uses associated with this message */
  toolUses?: Array<{
    id: string
    name: string
    status: 'pending' | 'running' | 'complete' | 'error' | 'cancelled' | 'awaitingPermission'
    /** Tool input parameters */
    input?: unknown
    /** Tool result/output */
    result?: unknown
    /** Whether tool resulted in error */
    isError?: boolean
    /** Timestamp when tool started (ms since epoch) */
    startedAt?: number
    /** Timestamp when tool completed (ms since epoch) */
    completedAt?: number
    /** Duration in milliseconds (computed from startedAt and completedAt) */
    durationMs?: number
  }>
  /** Activity stream for inline timeline restore (TIGER-2 FIX) */
  activityStream?: ActivityItem[]
  /** Migration 0017: Content blocks (images, PDFs) attached to this message */
  contentBlocks?: ContentBlockParam[]
  /** Migration 0014: Completion stats for historical messages */
  inputTokens?: number
  outputTokens?: number
  costUsd?: number
  durationMs?: number
  stopReason?: string
}
