/**
 * useStreamingMachineWrapper - Composed Streaming Hook
 *
 * Composes sub-hooks for session lifecycle management:
 * - useStreamingSession: Session creation, subscription, state sync
 * - useSessionIPC: Action methods (send, cancel, retry, etc.)
 *
 * This hook provides the backward-compatible API consumed by all chat components.
 *
 * T2.1 Tech Debt: Refactored from 1103 LOC monolith to composed hooks.
 */

'use client'

import { useRef } from 'react'
import type { StreamingSession } from '@/lib/sdk/streaming-session'
import type { ChatMessage, ToolUse, SessionInfo, PermissionRequest, ActiveQuestion } from '@/machines/streamingMachine'
import type { QueuedMessage } from '@/machines/streaming/types/message'
import type { QuestionResponse } from '@/components/chat/activity-types'
import type { ActivityItem } from '@/components/chat/activity-types'
import type { ChatQueryOptions } from '@/lib/ipc/chat'
import { useSessionIPC } from '@/hooks/useSessionIPC'
import type { PermissionScope } from '@/lib/ipc/permission'
import { useStreamingSession, _resetSessionManagerForTesting as _resetSessionManagerForTestingSession } from '@/hooks/useStreamingSession'

// =============================================================================
// Return Type (backward compatible with useStreamingMachine)
// =============================================================================

export interface UseStreamingMachineReturn {
  /** Current state value (idle, sending, streaming, complete, error) */
  stateValue: string
  /** All messages in the conversation */
  messages: ChatMessage[]
  /** Whether the machine is currently streaming */
  isStreaming: boolean
  /** Whether the machine is sending a message */
  isSending: boolean
  /** Current error, if any */
  error: Error | null
  /** Active tool uses */
  toolUses: ToolUse[]
  /** Session info (after complete) */
  session: SessionInfo | null
  /** Whether the streaming session is ready to accept messages (auto-send guard) */
  isSessionReady: boolean
  /** The activeSession id that `isSessionReady` refers to (auto-send swap guard) */
  readySessionId: string | null
  /** Save error, if conversation persistence failed */
  saveError: string | null
  /** Clear the save error state */
  clearSaveError: () => void
  /** Current thinking content */
  currentThinking: string
  /** Current retry attempt (0-based) */
  retryAttempt: number
  /** Send a new message */
  send: (prompt: string, options?: ChatQueryOptions) => Promise<void>
  /** Cancel the current request */
  cancel: () => Promise<void>
  /** Retry after an error */
  retry: () => void
  /** Reset the conversation */
  reset: () => void
  /** Load messages from a session (for session switching) */
  loadMessages: (messages: ChatMessage[]) => void
  /** Pending permission requests awaiting user response (Phase 6: Epic A2) */
  pendingPermissions: PermissionRequest[]
  /** Respond to a permission request (Phase 6: Epic A2) */
  respondToPermission: (response: {
    requestId: string
    decision: 'allow' | 'deny'
    persistence: 'once' | 'always'
    scope?: PermissionScope
    message?: string
  }) => Promise<void>
  /** Activity stream for timeline UI (Epic: Compact Activity Stream) */
  activityStream: ActivityItem[]
  /** Active and completed subagents (Epic A5: Subagents Integration) */
  subAgents: import('@/components/chat/activity-types').SubAgentInfo[]
  /** Last extracted agentId for resumption (Epic A5.11) */
  lastAgentId: string | null
  /** Real-time output token count during streaming (SDK Streaming Enhancements) */
  streamingOutputTokens: number
  /** Input tokens from last COMPLETE -- proxy for context window usage (Phase 2.5) */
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
  } | null
  /** Active question awaiting user response (AskUserQuestion feature) */
  activeQuestion: ActiveQuestion | null
  /** Respond to a user question - matches AskUserQuestion's onSubmit signature */
  respondToQuestion: (response: QuestionResponse) => Promise<void>
  /** A2UI: Navigate back to previous question in multi-question flow */
  goBackQuestion: () => void
  /** A2UI: Navigate forward to next question in multi-question flow */
  goForwardQuestion: () => void
  /** Pending queued messages awaiting processing (Message Queue) */
  pendingMessages: QueuedMessage[]
  /** Number of messages currently in the queue */
  queueSize: number
  /** Whether the queue has reached its maximum capacity */
  isQueueFull: boolean
  /** Whether messages were dropped due to queue overflow */
  queueOverflow: boolean
  /** Clear all pending messages from the queue */
  clearQueue: () => void
  /** Remove a specific message from the queue by ID */
  removeFromQueue: (messageId: string) => void
  /** Whether queue was preserved after an error (for UI notification) */
  queuePreservedOnError: boolean
  /** Last compact boundary event data (Phase 2: Session Resilience) */
  lastCompactBoundary: {
    preTokens: number
    trigger: string
    timestamp: number
  } | null
  /** Langfuse trace ID from last completed turn (for feedback thumbs up/down) */
  lastTraceId: string | null
  /** Whether the SDK is currently compacting the conversation */
  isCompacting: boolean
  /** Phase 3: Mark that a /clear command is in-flight awaiting SDK confirmation */
  setPendingClear: () => void
  /** Phase 3: Whether a /clear command is pending SDK confirmation */
  pendingClearCommand: boolean
  /** Phase 4: Current rate limit info (null when not rate-limited) */
  rateLimitInfo: {
    status: 'allowed_warning' | 'rejected'
    resetsAtSec: number | null
    rateLimitType: string | null
    receivedAt: number
  } | null
  /** Phase 3 (Billing): Balance warning from post-query check (null when healthy) */
  balanceWarning: {
    level: 'low' | 'critical' | 'exhausted'
    message: string
    balance: number
    included: number
    receivedAt: number
  } | null
  /** Latest CCW workflow event for progress display (undefined when no workflow active) */
  lastCcwEvent: {
    type: string
    timestamp: number
    [key: string]: unknown
  } | undefined
  /** Whether the streaming agent appears inactive (>5 min no events) */
  showInactivityWarning: boolean
  /** Dismiss the inactivity warning */
  dismissInactivityWarning: () => void
}

// =============================================================================
// Test Utilities
// =============================================================================

/**
 * Reset the singleton (for testing only)
 * @internal
 */
export function _resetSessionManagerForTesting(): void {
  _resetSessionManagerForTestingSession()
}

// =============================================================================
// Hook Implementation
// =============================================================================

/**
 * Composed streaming wrapper hook.
 * Delegates to useStreamingSession (lifecycle) and useSessionIPC (actions).
 */
export function useStreamingMachineWrapper(): UseStreamingMachineReturn {
  // Refs shared between sub-hooks (owned here, passed by ref)
  const sessionRef = useRef<StreamingSession | null>(null)
  const conversationIdRef = useRef<string | null>(null)
  const pendingTitleGeneration = useRef<{ prompt: string; conversationId: string } | null>(null)

  // Session lifecycle: creation, subscription, state sync, title, commands, todos
  const sessionHook = useStreamingSession({
    sessionRef,
    conversationIdRef,
    pendingTitleGeneration,
  })

  // Extract state from session snapshot
  const context = sessionHook.snapshot.context
  const stateValue = typeof sessionHook.snapshot.value === 'string' ? sessionHook.snapshot.value : 'idle'
  const error = sessionHook.initError || context.error

  // IPC action methods: send, cancel, retry, permissions, questions
  const pendingPermissionsMap = context.pendingPermissions as Map<string, PermissionRequest> | undefined
  const ipc = useSessionIPC(
    { sessionRef, conversationIdRef, pendingTitleGeneration },
    {
      messageCount: context.messages.length,
      pendingPermissionsMap,
      activeQuestion: context.activeQuestion ?? null,
    },
    sessionHook.setSaveError,
  )

  return {
    stateValue,
    messages: context.messages,
    isStreaming: stateValue === 'streaming',
    isSending: stateValue === 'sending',
    error,
    toolUses: context.toolUses,
    session: context.session,
    isSessionReady: sessionHook.isSessionReady,
    readySessionId: sessionHook.readySessionId,
    currentThinking: context.currentThinking,
    retryAttempt: context.retryAttempt,
    saveError: sessionHook.saveError,
    send: ipc.send,
    cancel: ipc.cancel,
    retry: ipc.retry,
    reset: ipc.reset,
    clearSaveError: ipc.clearSaveError,
    loadMessages: ipc.loadMessages,
    pendingPermissions: ipc.pendingPermissions,
    respondToPermission: ipc.respondToPermission,
    activityStream: context.activityStream ?? [],
    subAgents: context.subAgents ?? [],
    lastAgentId: context.lastAgentId ?? null,
    streamingOutputTokens: context.streamingOutputTokens ?? 0,
    contextInputTokens: context.contextInputTokens ?? 0,
    contextTokenBreakdown: context.contextTokenBreakdown ?? null,
    activeQuestion: context.activeQuestion ?? null,
    respondToQuestion: ipc.respondToQuestion,
    goBackQuestion: ipc.goBackQuestion,
    goForwardQuestion: ipc.goForwardQuestion,
    pendingMessages: context.pendingMessages ?? [],
    queueSize: (context.pendingMessages ?? []).length,
    isQueueFull: (context.pendingMessages ?? []).length >= (context.maxQueueSize ?? 5),
    queueOverflow: context.queueOverflow ?? false,
    clearQueue: ipc.clearQueue,
    removeFromQueue: ipc.removeFromQueue,
    queuePreservedOnError: context.queuePreservedOnError ?? false,
    lastCompactBoundary: context.lastCompactBoundary ?? null,
    lastTraceId: context.lastTraceId ?? null,
    isCompacting: context.isCompacting ?? false,
    setPendingClear: ipc.setPendingClear,
    pendingClearCommand: context.pendingClearCommand ?? false,
    rateLimitInfo: context.rateLimitInfo ?? null,
    balanceWarning: context.balanceWarning ?? null,
    lastCcwEvent: context.lastCcwEvent,
    showInactivityWarning: sessionHook.showInactivityWarning,
    dismissInactivityWarning: sessionHook.dismissInactivityWarning,
  }
}
