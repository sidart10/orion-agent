/**
 * Streaming Machine Context
 * Extracted from streamingMachine.ts (TD-007)
 *
 * Context type definition and initial context factory.
 */

import type { ActivityItem } from '@/components/chat/activity-types'
import type { SubAgentInfo } from '@/components/chat/activity-types'
import type { ContentBlockParam } from '@/lib/sdk/content-blocks'
import type { ChatMessage, ToolUse, PermissionRequest, PermissionHistoryEntry, SessionInfo, ActiveQuestion, QueuedMessage } from './types'

// =============================================================================
// Context Type
// =============================================================================

export interface StreamingContext {
  /** All messages in the conversation */
  messages: ChatMessage[]
  /** Current message being streamed */
  currentMessage: string
  /** Current thinking content */
  currentThinking: string
  /** Active request ID */
  requestId: string | null
  /** Current error */
  error: Error | null
  /** Active tool uses */
  toolUses: ToolUse[]
  /** Session info (updated on complete) */
  session: SessionInfo | null
  /** Current retry attempt (0-based) */
  retryAttempt: number
  /** Conversation ID for persistence (Story 3.7) */
  conversationId: string | null
  /** Pending user message for atomic save (Story 3.8) */
  pendingUserMessage: ChatMessage | null
  /**
   * Set by a manual RETRY that discarded a failed partial assistant message:
   * the retried turn's assistant message reuses this id, so its save
   * INSERT-OR-REPLACEs any row an intermediate save wrote for the failed
   * attempt instead of leaving an orphan partial answer in the DB.
   */
  retryAssistantMessageId: string | null
  /** SDK session ID for conversation resumption (persists across messages) */
  sdkSessionId: string | null
  /** Engine-neutral runtime session ID for fresh Pi conversation continuity */
  runtimeSessionId: string | null
  /** Pending permission requests awaiting user response (Phase 5: Epic A2) */
  pendingPermissions: Map<string, PermissionRequest>
  /** History of permission decisions (Phase 5: Epic A2) */
  permissionHistory: PermissionHistoryEntry[]
  /** Activity stream for interleaved timeline UI (Epic: Compact Activity Stream) */
  activityStream: ActivityItem[]
  /** Active and completed subagents (Epic A5: Subagents Integration) */
  subAgents: SubAgentInfo[]
  /** Last extracted agentId for resumption (A5.11) */
  lastAgentId: string | null
  /** Real-time output token count from streaming (updated via message_delta) */
  streamingOutputTokens: number
  /** Input tokens from last completed turn -- proxy for context window usage */
  contextInputTokens: number
  /** Token breakdown for context tooltip (null until first COMPLETE) */
  contextTokenBreakdown: {
    cacheReadTokens: number
    cacheCreationTokens: number
    uncachedInputTokens: number
    outputTokens: number
    costUsd: number
    model: string | null
    systemPromptTokensEstimate: number
    /** Real engine context window (TASK-004) — gauge prefers this over the
     *  selected-model lookup. Optional/null for old turns + the restore path. */
    contextWindow?: number | null
  } | null
  /** Active question awaiting user response (AskUserQuestion Feature) */
  activeQuestion: ActiveQuestion | null
  /** Queued messages waiting to be sent (Message Queue Feature) */
  pendingMessages: QueuedMessage[]
  /** Maximum queue size (Message Queue Feature) */
  maxQueueSize: number
  /** Whether the queue overflowed (Message Queue Feature) */
  queueOverflow: boolean
  /** Content from last dequeued message, consumed by StreamingSession (Message Queue Feature) */
  _dequeuedContent: string | null
  /** Content blocks from last dequeued message (Message Queue Feature) */
  _dequeuedContentBlocks: ContentBlockParam[] | null
  /** Whether queue was preserved after an error (for UI notification) */
  queuePreservedOnError: boolean
  /** Last compact boundary event data (Phase 2: Session Resilience) */
  lastCompactBoundary: {
    preTokens: number
    trigger: string
    timestamp: number
  } | null
  /** Whether the SDK is currently compacting the conversation */
  isCompacting: boolean
  /** Phase 3: /clear command is in-flight, awaiting SDK confirmation before UI reset */
  pendingClearCommand: boolean
  /** Langfuse trace ID from last completed turn (for feedback UI) */
  lastTraceId: string | null
  /** Current rate limit info (null when not rate-limited) */
  rateLimitInfo: {
    status: 'allowed_warning' | 'rejected'
    /** Unix SECONDS (not ms!) -- SDK convention verified from cli.js source */
    resetsAtSec: number | null
    rateLimitType: string | null
    receivedAt: number
  } | null
  /** Phase 3 (Billing): Balance warning from Worker post-query check */
  balanceWarning: {
    level: 'low' | 'critical' | 'exhausted'
    message: string
    balance: number
    included: number
    receivedAt: number
  } | null
  /** Latest CCW (Claude Code Workflows) event for UI progress display */
  lastCcwEvent: {
    type: string
    timestamp: number
    [key: string]: unknown
  } | undefined
}

// =============================================================================
// Initial Context
// =============================================================================

export const initialContext: StreamingContext = {
  messages: [],
  currentMessage: '',
  currentThinking: '',
  requestId: null,
  error: null,
  toolUses: [],
  session: null,
  retryAttempt: 0,
  conversationId: null,
  pendingUserMessage: null,
  retryAssistantMessageId: null,
  sdkSessionId: null,
  runtimeSessionId: null,
  pendingPermissions: new Map(),
  permissionHistory: [],
  activityStream: [],
  // Epic A5: Subagents Integration
  subAgents: [],
  lastAgentId: null,
  // Real-time streaming token count (reset on new message)
  streamingOutputTokens: 0,
  // Context window usage (input tokens from last COMPLETE)
  contextInputTokens: 0,
  // Cache/token breakdown for tooltip (null until first COMPLETE)
  contextTokenBreakdown: null,
  // AskUserQuestion Feature
  activeQuestion: null,
  // Message Queue Feature
  pendingMessages: [],
  maxQueueSize: 5,
  queueOverflow: false,
  _dequeuedContent: null,
  _dequeuedContentBlocks: null,
  // Queue Preservation on Error (Bug 3)
  queuePreservedOnError: false,
  // Compact Boundary (Phase 2: Session Resilience)
  lastCompactBoundary: null,
  // Compacting Status (Phase 2: Handle compacting status message)
  isCompacting: false,
  // Phase 3: /clear command pending SDK confirmation
  pendingClearCommand: false,
  // Langfuse Feedback
  lastTraceId: null,
  // Phase 4: Rate limit info
  rateLimitInfo: null,
  // Phase 3 (Billing): Balance warning
  balanceWarning: null,
  // CCW (Claude Code Workflows): Latest event
  lastCcwEvent: undefined,
}
