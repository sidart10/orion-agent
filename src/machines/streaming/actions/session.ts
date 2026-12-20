/**
 * Session Actions
 * Extracted from streamingMachine.ts (TD-007)
 *
 * Actions for session lifecycle (set, reset, restore, etc.)
 */

import { typedAssign as assign } from '../typed-assign'
import { initialContext } from '../context'

// =============================================================================
// Session / Lifecycle Actions
// =============================================================================

export const setRequestId = assign({
  requestId: ({ event }) => {
    if (event.type !== 'STREAM_START') return null
    return event.requestId
  },
})

export const setSession = assign({
  session: ({ event }) => {
    if (event.type !== 'COMPLETE') return null
    return {
      id: event.sessionId,
      costUsd: event.costUsd,
      tokenCount: event.tokenCount,
      durationMs: event.durationMs,
      stopReason: event.stopReason ?? 'end_turn',
    }
  },
  runtimeSessionId: ({ context, event }) => {
    if (event.type !== 'COMPLETE') return context.runtimeSessionId
    return event.runtimeSessionId ?? context.runtimeSessionId
  },
  // Phase 2.5: Track input tokens for context usage bar
  contextInputTokens: ({ event }) => {
    if (event.type !== 'COMPLETE') return 0
    return event.inputTokens
  },
  // Langfuse: Capture traceId for feedback UI
  lastTraceId: ({ event }) => {
    if (event.type !== 'COMPLETE') return null
    return event.traceId ?? null
  },
  // Cache/token breakdown for tooltip
  contextTokenBreakdown: ({ event }) => {
    if (event.type !== 'COMPLETE') return null
    // Populate if we have ANY breakdown signal. TASK-004: include contextWindow
    // here so a Pi turn (which emits no cache tokens) still carries the engine's
    // real window to the gauge — without it the Pi breakdown would stay null and
    // the window would be dropped.
    if (
      event.cacheReadTokens == null &&
      event.cacheCreationTokens == null &&
      event.contextWindow == null
    ) {
      return null
    }
    return {
      cacheReadTokens: event.cacheReadTokens ?? 0,
      cacheCreationTokens: event.cacheCreationTokens ?? 0,
      uncachedInputTokens: event.uncachedInputTokens ?? 0,
      outputTokens: event.outputTokens ?? 0,
      costUsd: event.costUsd,
      model: event.model || null,
      systemPromptTokensEstimate: event.systemPromptTokensEstimate ?? 0,
      // TASK-004: engine-supplied window — gauge prefers this over the
      // selected-model lookup (null when absent → graceful fallback).
      contextWindow: event.contextWindow ?? null,
    }
  },
})

export const setSdkSessionId = assign({
  sdkSessionId: ({ event }) => {
    if (event.type !== 'SET_SDK_SESSION_ID') return null
    return event.sdkSessionId
  },
})

export const setRuntimeSessionId = assign({
  runtimeSessionId: ({ event }) => {
    if (event.type !== 'SET_RUNTIME_SESSION_ID') return null
    return event.runtimeSessionId
  },
})

// Phase 2.5: Restore persisted context token count on session switch
export const restoreContextTokens = assign({
  contextInputTokens: ({ event }) => {
    if (event.type !== 'RESTORE_CONTEXT_TOKENS') return 0
    return event.inputTokens
  },
  contextTokenBreakdown: ({ event }) => {
    if (event.type !== 'RESTORE_CONTEXT_TOKENS') return null
    return event.breakdown ?? null
  },
})

// Real-time context token update from message_start events during streaming
export const setContextTokens = assign({
  contextInputTokens: ({ event }) => {
    if (event.type !== 'SET_CONTEXT_TOKENS') return 0
    return event.inputTokens
  },
})

export const setError = assign({
  error: ({ event }) => {
    if (event.type !== 'ERROR') return null
    return event.error
  },
})

export const clearError = assign({
  error: () => null,
})

// Task 05: Preserve session-level state (conversation and runtime identities)
// while clearing transient conversation state.
// This allows clearing UI state without losing session identity.
export const resetContext = assign(({ context }) => ({
  ...initialContext,
  // Preserve session-level state
  conversationId: context.conversationId,
  sdkSessionId: context.sdkSessionId,
  runtimeSessionId: context.runtimeSessionId,
  // Clear activity stream (already [] in initialContext, but explicit for clarity)
  activityStream: [],
  // Clear message queue on reset (already [] in initialContext, but explicit for clarity)
  pendingMessages: [],
}))

export const incrementRetry = assign({
  retryAttempt: ({ context }) => context.retryAttempt + 1,
})

export const resetRetry = assign({
  retryAttempt: () => 0,
  // Reset streaming token count for new message
  streamingOutputTokens: () => 0,
})

export const setConversationId = assign({
  conversationId: ({ event }) => {
    if (event.type !== 'SET_CONVERSATION_ID') return null
    return event.conversationId
  },
})

/** Update streaming output token count */
export const updateStreamingTokens = assign({
  streamingOutputTokens: ({ event }) => {
    if (event.type !== 'USAGE_UPDATE') return 0
    return event.outputTokens
  },
})

/** Phase 2 (Session Resilience): Store compact boundary event data for UI notification */
export const setCompactBoundary = assign({
  lastCompactBoundary: ({ event }) => {
    if (event.type !== 'COMPACT_BOUNDARY') return null
    return {
      preTokens: event.preTokens,
      trigger: event.trigger,
      timestamp: Date.now(),
    }
  },
})

/** Compacting Status: Mark that the SDK is compacting the conversation */
export const setCompacting = assign({
  isCompacting: () => true,
})

/** Compacting Status: Clear the compacting flag (after COMPLETE, ERROR, or CANCEL) */
export const clearCompacting = assign({
  isCompacting: () => false,
})

/** Phase 3: Mark that a /clear command is in-flight awaiting SDK confirmation */
export const setPendingClear = assign({
  pendingClearCommand: () => true,
})

/** Phase 3: Clear the pendingClearCommand flag (after completion or error) */
export const clearPendingClear = assign({
  pendingClearCommand: () => false,
})

/**
 * Phase 3: Reset context on /clear completion.
 * Called when COMPLETE arrives and pendingClearCommand is true.
 * Preserves session-level state while clearing all transient state.
 */
export const resetOnClearComplete = assign(({ context }) => ({
  ...initialContext,
  // Preserve session-level state
  conversationId: context.conversationId,
  sdkSessionId: context.sdkSessionId,
  runtimeSessionId: context.runtimeSessionId,
  // Clear the pending clear flag
  pendingClearCommand: false,
  // Explicitly clear everything (already [] in initialContext, but for clarity)
  activityStream: [],
  pendingMessages: [],
}))

/** Phase 4: Store rate limit info from SDK event */
export const setRateLimitInfo = assign({
  rateLimitInfo: ({ event }) => {
    if (event.type !== 'RATE_LIMITED') return null
    return {
      status: event.status,
      // resetsAt from SDK is Unix SECONDS (verified from cli.js source)
      resetsAtSec: event.resetsAt ?? null,
      rateLimitType: event.rateLimitType ?? null,
      receivedAt: Date.now(),
    }
  },
})

/** Phase 4: Clear rate limit info (when SDK resumes after rate limit) */
export const clearRateLimitInfo = assign({
  rateLimitInfo: () => null,
})

/** Phase 3 (Billing): Store balance warning from Worker post-query check */
export const setBalanceWarning = assign({
  balanceWarning: ({ event }) => {
    if (event.type !== 'BALANCE_WARNING') return null
    return {
      level: event.level,
      message: event.message,
      balance: event.balance,
      included: event.included,
      receivedAt: Date.now(),
    }
  },
})
