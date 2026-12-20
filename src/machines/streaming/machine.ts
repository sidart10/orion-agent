/**
 * Streaming State Machine
 * Extracted from streamingMachine.ts (TD-007)
 *
 * XState v5 machine for managing streaming chat state.
 *
 * States:
 * - idle: Ready to send a message
 * - sending: Message sent, waiting for response to start
 * - streaming: Receiving streamed response chunks
 * - complete: Response finished successfully
 * - cancelled: User cancelled the stream
 * - error: An error occurred
 *
 * Supports:
 * - Text streaming with partial chunks
 * - Thinking/reasoning display
 * - Tool use tracking
 * - Session/cost tracking
 * - Budget warnings (NFR-5.7)
 */

import { setup } from 'xstate'
import type { StreamingContext } from './context'
import { initialContext } from './context'
import type { StreamingEvent } from './events'
import {
  // Message actions
  addUserMessage,
  loadMessagesWithCleanup,
  startAssistantMessage,
  appendChunk,
  appendThinking,
  finalizeMessage,
  clearPendingUserMessage,
  discardFailedTurn,
  // Tool actions
  addToolUse,
  completeToolUse,
  markToolsErrored,
  markToolsCancelled,
  // Permission actions
  addPendingPermission,
  setToolAwaitingPermission,
  removePendingPermission,
  updateToolAfterPermission,
  addPermissionHistory,
  addPermissionMemoryHitHistory,
  markToolAsAutoAllowed,
  // Activity stream actions
  pushThinkingToStream,
  finalizeThinkingInStream,
  finalizeTextInStream,
  pushToolStartingToStream,
  pushToolToStream,
  updateToolInStream,
  pushPermissionToStream,
  updatePermissionInStream,
  markToolsErroredInStream,
  markToolsCancelledInStream,
  restoreActivityStream,
  pushHookToStream,
  updateToolProgressInStream,
  // Subagent actions
  addSubAgent,
  completeSubAgent,
  handleTaskStarted,
  handleTaskProgress,
  handleTaskNotification,
  // Question actions
  handleQuestionRequest,
  handleQuestionAdvance,
  handleQuestionBack,
  handleQuestionForward,
  handleQuestionResponse,
  // Queue actions (Message Queue Feature)
  enqueueMessage,
  dequeueMessage,
  clearDequeuedContent,
  clearQueue,
  removeFromQueue,
  reorderQueue,
  requeueFailedMessage,
  markQueuePreservedOnError,
  clearQueuePreservedOnError,
  // Session/lifecycle actions
  setRequestId,
  setSession,
  setSdkSessionId,
  setRuntimeSessionId,
  setError,
  clearError,
  resetContext,
  incrementRetry,
  resetRetry,
  setConversationId,
  updateStreamingTokens,
  restoreContextTokens,
  setContextTokens,
  setCompactBoundary,
  // Compacting Status (Phase 2: Handle compacting status message)
  setCompacting,
  clearCompacting,
  // Phase 3: /clear async flow
  setPendingClear,
  clearPendingClear,
  resetOnClearComplete,
  // Phase 4: Rate limit actions
  setRateLimitInfo,
  clearRateLimitInfo,
  // Phase 3 (Billing): Balance warning action
  setBalanceWarning,
  // CCW (Claude Code Workflows) actions
  storeCcwEvent,
  // CLI delegation actions (Phase 3-4)
  handleCliDelegation,
  handleDelegationComplete,
  // IMPL-033: HTML stream actions (Claude-only incremental canvas HTML)
  initHtmlStream,
  resetHtmlStream,
  abortHtmlStream,
  processHtmlStream,
} from './actions'

// =============================================================================
// Machine Input Type
// =============================================================================

/**
 * Input type for the streaming machine.
 * Used by createActor() to pass initial values (e.g., conversationId from StreamingSession).
 */
export interface StreamingMachineInput {
  conversationId?: string
  sdkSessionId?: string
  runtimeSessionId?: string
  maxQueueSize?: number
}

// =============================================================================
// Streaming State Machine (XState v5)
// =============================================================================

/**
 * Streaming State Machine (XState v5)
 *
 * Task 06 Fix: Context is now a factory function that consumes the input parameter.
 * This allows StreamingSession to pass conversationId via createActor(machine, { input: { conversationId } }).
 */
export const streamingMachine = setup({
  types: {} as {
    context: StreamingContext
    events: StreamingEvent
    input: StreamingMachineInput
  },
  guards: {
    hasQueuedMessages: ({ context }: { context: StreamingContext }) => context.pendingMessages.length > 0,
    hasPendingClear: ({ context }: { context: StreamingContext }) => context.pendingClearCommand === true,
    hasPendingClearAndQueue: ({ context }: { context: StreamingContext }) =>
      context.pendingClearCommand === true && context.pendingMessages.length > 0,
  },
  actions: {
    addUserMessage: addUserMessage,
    loadMessagesWithCleanup: loadMessagesWithCleanup,
    startAssistantMessage: startAssistantMessage,
    appendChunk: appendChunk,
    appendThinking: appendThinking,
    finalizeMessage: finalizeMessage,
    clearPendingUserMessage: clearPendingUserMessage,
    discardFailedTurn: discardFailedTurn,
    addToolUse: addToolUse,
    completeToolUse: completeToolUse,
    markToolsErrored: markToolsErrored,
    markToolsCancelled: markToolsCancelled,
    addPendingPermission: addPendingPermission,
    setToolAwaitingPermission: setToolAwaitingPermission,
    removePendingPermission: removePendingPermission,
    updateToolAfterPermission: updateToolAfterPermission,
    addPermissionHistory: addPermissionHistory,
    addPermissionMemoryHitHistory: addPermissionMemoryHitHistory,
    markToolAsAutoAllowed: markToolAsAutoAllowed,
    pushThinkingToStream: pushThinkingToStream,
    finalizeThinkingInStream: finalizeThinkingInStream,
    finalizeTextInStream: finalizeTextInStream,
    pushToolStartingToStream: pushToolStartingToStream,
    pushToolToStream: pushToolToStream,
    updateToolInStream: updateToolInStream,
    pushPermissionToStream: pushPermissionToStream,
    updatePermissionInStream: updatePermissionInStream,
    markToolsErroredInStream: markToolsErroredInStream,
    markToolsCancelledInStream: markToolsCancelledInStream,
    restoreActivityStream: restoreActivityStream,
    pushHookToStream: pushHookToStream,
    updateToolProgressInStream: updateToolProgressInStream,
    addSubAgent: addSubAgent,
    completeSubAgent: completeSubAgent,
    handleTaskStarted: handleTaskStarted,
    handleTaskProgress: handleTaskProgress,
    handleTaskNotification: handleTaskNotification,
    storeCcwEvent: storeCcwEvent,
    handleCliDelegation: handleCliDelegation,
    handleDelegationComplete: handleDelegationComplete,
    handleQuestionRequest: handleQuestionRequest,
    handleQuestionAdvance: handleQuestionAdvance,
    handleQuestionBack: handleQuestionBack,
    handleQuestionForward: handleQuestionForward,
    handleQuestionResponse: handleQuestionResponse,
    setRequestId: setRequestId,
    setSession: setSession,
    setSdkSessionId: setSdkSessionId,
    setRuntimeSessionId: setRuntimeSessionId,
    setError: setError,
    clearError: clearError,
    resetContext: resetContext,
    incrementRetry: incrementRetry,
    resetRetry: resetRetry,
    setConversationId: setConversationId,
    updateStreamingTokens: updateStreamingTokens,
    // Queue actions (Message Queue Feature)
    enqueueMessage: enqueueMessage,
    dequeueMessage: dequeueMessage,
    clearDequeuedContent: clearDequeuedContent,
    clearQueue: clearQueue,
    removeFromQueue: removeFromQueue,
    reorderQueue: reorderQueue,
    requeueFailedMessage: requeueFailedMessage,
    // Queue Preservation on Error (Bug 3)
    markQueuePreservedOnError: markQueuePreservedOnError,
    clearQueuePreservedOnError: clearQueuePreservedOnError,
    // Context Usage Bar (Phase 2.5)
    restoreContextTokens: restoreContextTokens,
    setContextTokens: setContextTokens,
    // Compact Boundary (Phase 2: Session Resilience)
    setCompactBoundary: setCompactBoundary,
    // Compacting Status (Phase 2: Handle compacting status message)
    setCompacting: setCompacting,
    clearCompacting: clearCompacting,
    // Phase 3: /clear async flow
    setPendingClear: setPendingClear,
    clearPendingClear: clearPendingClear,
    resetOnClearComplete: resetOnClearComplete,
    // Phase 4: Rate limit actions
    setRateLimitInfo: setRateLimitInfo,
    clearRateLimitInfo: clearRateLimitInfo,
    // Phase 3 (Billing): Balance warning action
    setBalanceWarning: setBalanceWarning,
    // IMPL-033: HTML stream actions (Claude-only incremental canvas HTML)
    initHtmlStream: initHtmlStream,
    resetHtmlStream: resetHtmlStream,
    // R2: clear stuck htmlStreaming flags on machine abort (CANCEL / ERROR only).
    abortHtmlStream: abortHtmlStream,
    processHtmlStream: processHtmlStream,
  },
}).createMachine({

    id: 'streaming',
    initial: 'idle',
    // XState v5: context factory function receives { input } and returns initial context
    // This replaces the static `context: initialContext` which ignored the input parameter
    context: ({ input }: { input?: StreamingMachineInput }) => ({
      ...initialContext,
      conversationId: input?.conversationId ?? null,
      sdkSessionId: input?.sdkSessionId ?? null,
      runtimeSessionId: input?.runtimeSessionId ?? null,
      maxQueueSize: input?.maxQueueSize ?? 5,
    }),
    // ROOT-level event handlers - work from ANY state
    on: {
      RESTORE_ACTIVITY_STREAM: {
        actions: ['restoreActivityStream'],
      },
      // AskUserQuestion events (handled globally - can arrive during any state)
      QUESTION_REQUEST: {
        actions: ['handleQuestionRequest'],
      },
      QUESTION_ADVANCE: {
        actions: ['handleQuestionAdvance'],
      },
      QUESTION_RESPONSE: {
        actions: ['handleQuestionResponse'],
      },
      QUESTION_BACK: {
        actions: ['handleQuestionBack'],
      },
      QUESTION_FORWARD: {
        actions: ['handleQuestionForward'],
      },
      // Message Queue management events (work from any state)
      CLEAR_QUEUE: {
        actions: ['clearQueue'],
      },
      REMOVE_FROM_QUEUE: {
        actions: ['removeFromQueue'],
      },
      REORDER_QUEUE: {
        actions: ['reorderQueue'],
      },
      CLEAR_DEQUEUED_CONTENT: {
        actions: ['clearDequeuedContent'],
      },
      REQUEUE_FAILED_MESSAGE: {
        actions: ['requeueFailedMessage'],
      },
      // Context Usage Bar (Phase 2.5): Restore persisted input token count
      RESTORE_CONTEXT_TOKENS: {
        actions: ['restoreContextTokens'],
      },
      // Context Usage Bar: Real-time update from message_start during streaming
      SET_CONTEXT_TOKENS: {
        actions: ['setContextTokens'],
      },
      // Compact Boundary (Phase 2: Session Resilience): Context compaction notification
      COMPACT_BOUNDARY: {
        actions: ['setCompactBoundary'],
      },
      // Compacting Status (Phase 2: Handle compacting status message)
      COMPACTING: {
        actions: ['setCompacting'],
      },
      // Phase 3: /clear async flow — mark pending clear from any state
      SET_PENDING_CLEAR: {
        actions: ['setPendingClear'],
      },
      SET_RUNTIME_SESSION_ID: {
        actions: ['setRuntimeSessionId'],
      },
    },
    states: {
      idle: {
        on: {
          SEND: {
            target: 'sending',
            actions: ['addUserMessage'],
          },
          SET_CONVERSATION_ID: {
            actions: ['setConversationId'],
          },
          SET_SDK_SESSION_ID: {
            actions: ['setSdkSessionId'],
          },
          RESET: {
            actions: ['resetContext', 'resetHtmlStream'],
          },
          LOAD_MESSAGES: {
            actions: ['loadMessagesWithCleanup'],
          },
          // ISS-20260424-001 TASK-002 — cold-start errors that arrive while the
          // machine is still in idle (e.g. Pi failures before STREAM_START)
          // must transition to error so the UI can surface them. Previously
          // such errors were silently dropped because idle had no ERROR handler.
          // Matches the sending/streaming ERROR actions for parity.
          // R2: abortHtmlStream clears any stuck htmlStreaming flag (defensive —
          // a stream is unlikely in idle, but errors can arrive here cold-start).
          ERROR: {
            target: 'error',
            actions: ['setError', 'abortHtmlStream'],
          },
          // Balance warning events (Phase 3: Billing Auto-Reload)
          // May arrive in idle since balance check is fire-and-forget after query completion
          BALANCE_WARNING: {
            actions: ['setBalanceWarning'],
          },
          // Phase 4: Background delegation completion — may arrive in ANY state
          DELEGATION_COMPLETE: { actions: ['handleDelegationComplete'] },
        },
      },
      sending: {
        on: {
          // Queue message when busy (Message Queue Feature)
          SEND: {
            actions: ['enqueueMessage'],
          },
          STREAM_START: {
            target: 'streaming',
            // clearError: a manual RETRY keeps the failed turn's error card up
            // ("Retrying…") until the re-sent turn actually starts.
            actions: ['setRequestId', 'startAssistantMessage', 'resetRetry', 'clearError', 'initHtmlStream'],
          },
          // Race condition fix: Handle events that may arrive before STREAM_START
          // The SDK can emit tool/thinking events before the stream officially "starts"
          TOOL_STARTING: {
            // Early tool detection - just push to activity stream (no input yet)
            actions: ['pushToolStartingToStream'],
          },
          TOOL_START: {
            // Finalize thinking before pushing tool (agentic: think→tool transitions)
            actions: ['addToolUse', 'finalizeThinkingInStream', 'finalizeTextInStream', 'pushToolToStream'],
          },
          TOOL_PROGRESS: {
            actions: ['updateToolProgressInStream'],
          },
          // IMPL-033: partial canvas tool-input JSON may arrive before STREAM_START
          // transitions us to streaming — handle it here too so early html partials
          // are not dropped (mirrors TOOL_PROGRESS being wired on both states).
          TOOL_INPUT_DELTA: {
            actions: ['processHtmlStream'],
          },
          USAGE_UPDATE: {
            actions: ['updateStreamingTokens'],
          },
          THINKING: {
            actions: ['appendThinking', 'finalizeTextInStream', 'pushThinkingToStream'],
          },
          CHUNK: {
            actions: ['finalizeThinkingInStream', 'appendChunk'],
          },
          // Subagent events can arrive during sending (before STREAM_START transitions to streaming)
          SUBAGENT_START: {
            actions: ['addSubAgent'],
          },
          SUBAGENT_COMPLETE: {
            actions: ['completeSubAgent'],
          },
          // Task progress events (Phase 3: Agent Robustness)
          TASK_STARTED: {
            actions: ['handleTaskStarted'],
          },
          TASK_PROGRESS: {
            actions: ['handleTaskProgress'],
          },
          TASK_NOTIFICATION: {
            actions: ['handleTaskNotification'],
          },
          // Rate limit events (Phase 4: Agent Robustness)
          RATE_LIMITED: {
            actions: ['setRateLimitInfo'],
          },
          // Balance warning events (Phase 3: Billing Auto-Reload)
          BALANCE_WARNING: {
            actions: ['setBalanceWarning'],
          },
          // CCW (Claude Code Workflows) events — pass-through to context
          CCW_FLOW_UPDATE: { actions: ['storeCcwEvent'] },
          CCW_QUEUE_UPDATE: { actions: ['storeCcwEvent'] },
          CCW_LOOP_UPDATE: { actions: ['storeCcwEvent'] },
          CCW_CLI_OUTPUT: { actions: ['handleCliDelegation'] },
          DELEGATION_COMPLETE: { actions: ['handleDelegationComplete'] },
          CANCEL: {
            target: 'cancelled',
            // Allow cancel even before stream starts — same actions as streaming CANCEL
            // R2: abortHtmlStream clears any stuck htmlStreaming flag on cancel.
            actions: ['finalizeTextInStream', 'markToolsCancelled', 'markToolsCancelledInStream', 'clearCompacting', 'abortHtmlStream'],
          },
          ERROR: {
            target: 'error',
            // Finalize text before error, mark tools as errored (GAP-5), preserve queue for retry
            // Phase 3: Clear pendingClearCommand on error
            // R2: abortHtmlStream clears any stuck htmlStreaming flag on error.
            actions: ['finalizeTextInStream', 'markToolsErrored', 'markToolsErroredInStream', 'setError', 'markQueuePreservedOnError', 'clearPendingClear', 'clearCompacting', 'abortHtmlStream'],
          },
          LOAD_MESSAGES: {
            target: 'idle',
            actions: ['loadMessagesWithCleanup'],
          },
        },
      },
      streaming: {
        // NOTE: No timeout - Orion is designed for long-running agentic tasks
        // that can run for hours. Users can cancel manually if needed.
        // Previously had a 5-minute timeout that killed sessions during subagent work.
        exit: ['resetHtmlStream'],
        on: {
          // Queue message when busy (Message Queue Feature)
          SEND: {
            actions: ['enqueueMessage'],
          },
          CHUNK: {
            // Finalize thinking FIRST (before text is added), then append chunk.
            // Clear rate limit info when text resumes (SDK recovered from rate limit).
            actions: ['finalizeThinkingInStream', 'appendChunk', 'clearRateLimitInfo'],
          },
          THINKING: {
            // Finalize text before pushing thinking to stream
            actions: ['appendThinking', 'finalizeTextInStream', 'pushThinkingToStream'],
          },
          TOOL_STARTING: {
            // Early tool detection from stream - show "using X..." immediately
            actions: ['pushToolStartingToStream'],
          },
          TOOL_START: {
            // Finalize thinking + text before pushing tool (agentic: think→tool transitions)
            actions: ['addToolUse', 'finalizeThinkingInStream', 'finalizeTextInStream', 'pushToolToStream'],
          },
          USAGE_UPDATE: {
            // Real-time token count updates
            actions: ['updateStreamingTokens'],
          },
          TOOL_COMPLETE: {
            // Update in both legacy toolUses AND new activityStream
            actions: ['completeToolUse', 'updateToolInStream'],
          },
          TOOL_PROGRESS: {
            actions: ['updateToolProgressInStream'],
          },
          // IMPL-033: accumulate canvas tool-input partials -> incremental HTML preview.
          TOOL_INPUT_DELTA: {
            actions: ['processHtmlStream'],
          },
          COMPLETE: [
            {
              // Phase 3: /clear completed — reset UI, go to idle
              guard: 'hasPendingClear',
              target: 'idle',
              actions: ['finalizeThinkingInStream', 'finalizeTextInStream', 'finalizeMessage', 'setSession', 'resetOnClearComplete'],
            },
            {
              // Guard: if queue has messages, dequeue and go to sending
              guard: 'hasQueuedMessages',
              target: 'sending',
              actions: ['finalizeThinkingInStream', 'finalizeTextInStream', 'finalizeMessage', 'setSession', 'dequeueMessage', 'clearCompacting'],
            },
            {
              // Default: no queued messages, go to complete
              target: 'complete',
              actions: ['finalizeThinkingInStream', 'finalizeTextInStream', 'finalizeMessage', 'setSession', 'clearDequeuedContent', 'clearCompacting'],
            },
          ],
          ERROR: {
            target: 'error',
            // Finalize text before error, mark tools as errored (GAP-5), preserve queue for retry.
            // Bug 3 Fix: Queue is preserved so users don't lose queued messages on error.
            // UI shows notification that queue is preserved and will send on retry.
            // Phase 3: Clear pendingClearCommand flag on error (don't wipe messages on failure)
            // R2: abortHtmlStream clears any stuck htmlStreaming flag mid-stream error.
            actions: ['finalizeTextInStream', 'markToolsErrored', 'markToolsErroredInStream', 'setError', 'markQueuePreservedOnError', 'clearPendingClear', 'clearCompacting', 'abortHtmlStream'],
          },
          CANCEL: {
            target: 'cancelled',
            // Finalize text before cancel to stop streaming cursor, then mark tools cancelled
            // R2: abortHtmlStream clears any stuck htmlStreaming flag on user-cancel.
            actions: ['finalizeTextInStream', 'markToolsCancelled', 'markToolsCancelledInStream', 'clearCompacting', 'abortHtmlStream'],
          },
          // Permission events (Phase 5: Epic A2)
          // These run in parallel to streaming - permission requests don't interrupt streaming
          PERMISSION_REQUEST: {
            // Push to both legacy pendingPermissions AND new activityStream
            actions: ['addPendingPermission', 'setToolAwaitingPermission', 'pushPermissionToStream'],
          },
          PERMISSION_RESPONDED: {
            // Order matters: read from pendingPermissions BEFORE removing
            // Also update resolution in activityStream
            actions: ['updateToolAfterPermission', 'addPermissionHistory', 'removePendingPermission', 'updatePermissionInStream'],
          },
          PERMISSION_MEMORY_HIT: {
            actions: ['addPermissionMemoryHitHistory', 'markToolAsAutoAllowed'],
          },
          // Hook events (Epic A5: Hooks Integration)
          HOOK_EVENT: {
            actions: ['pushHookToStream'],
          },
          // Subagent events (Epic A5: Subagents Integration)
          SUBAGENT_START: {
            actions: ['addSubAgent'],
          },
          SUBAGENT_COMPLETE: {
            actions: ['completeSubAgent'],
          },
          // Task progress events (Phase 3: Agent Robustness)
          TASK_STARTED: {
            actions: ['handleTaskStarted'],
          },
          TASK_PROGRESS: {
            actions: ['handleTaskProgress'],
          },
          TASK_NOTIFICATION: {
            actions: ['handleTaskNotification'],
          },
          // Rate limit events (Phase 4: Agent Robustness)
          RATE_LIMITED: {
            actions: ['setRateLimitInfo'],
          },
          // Balance warning events (Phase 3: Billing Auto-Reload)
          BALANCE_WARNING: {
            actions: ['setBalanceWarning'],
          },
          // CCW (Claude Code Workflows) events — pass-through to context
          CCW_FLOW_UPDATE: { actions: ['storeCcwEvent'] },
          CCW_QUEUE_UPDATE: { actions: ['storeCcwEvent'] },
          CCW_LOOP_UPDATE: { actions: ['storeCcwEvent'] },
          CCW_CLI_OUTPUT: { actions: ['handleCliDelegation'] },
          DELEGATION_COMPLETE: { actions: ['handleDelegationComplete'] },
          LOAD_MESSAGES: {
            target: 'idle',
            actions: ['loadMessagesWithCleanup'],
          },
        },
      },
      complete: {
        on: {
          SEND: {
            target: 'sending',
            actions: ['addUserMessage'],
          },
          RESET: {
            target: 'idle',
            actions: ['resetContext', 'resetHtmlStream'],
          },
          SET_SDK_SESSION_ID: {
            actions: ['setSdkSessionId'],
          },
          LOAD_MESSAGES: {
            target: 'idle',
            actions: ['loadMessagesWithCleanup'],
          },
          // Balance warning events (Phase 3: Billing Auto-Reload)
          // May arrive after query completes
          BALANCE_WARNING: {
            actions: ['setBalanceWarning'],
          },
          // Phase 4: Background delegation completion — may arrive after query completes
          DELEGATION_COMPLETE: { actions: ['handleDelegationComplete'] },
        },
      },
      cancelled: {
        on: {
          SEND: {
            target: 'sending',
            actions: ['addUserMessage'],
          },
          RESET: {
            target: 'idle',
            actions: ['resetContext', 'resetHtmlStream'],
          },
          // TIGER-2 FIX: Allow loading messages when switching sessions from cancelled state
          LOAD_MESSAGES: {
            target: 'idle',
            actions: ['loadMessagesWithCleanup'],
          },
          // Phase 4: Background delegation completion — may arrive in any state
          DELEGATION_COMPLETE: { actions: ['handleDelegationComplete'] },
        },
      },
      error: {
        on: {
          RETRY: {
            target: 'sending',
            // discardFailedTurn: drop the failed partial answer + per-turn
            // state so the re-sent turn renders (and persists) as one clean
            // assistant message. The user message stays (no second bubble).
            actions: ['discardFailedTurn', 'incrementRetry', 'clearQueuePreservedOnError'],
          },
          RESET: {
            target: 'idle',
            actions: ['resetContext', 'resetRetry', 'clearQueuePreservedOnError', 'resetHtmlStream'],
          },
          SEND: {
            target: 'sending',
            actions: ['addUserMessage', 'clearError', 'resetRetry', 'clearQueuePreservedOnError'],
          },
          // TIGER-2 FIX: Allow loading messages when switching sessions from error state
          LOAD_MESSAGES: {
            target: 'idle',
            actions: ['loadMessagesWithCleanup'],
          },
          // Phase 4: Background delegation completion — may arrive in any state
          DELEGATION_COMPLETE: { actions: ['handleDelegationComplete'] },
        },
      },
    },
  }
)

// =============================================================================
// Type Exports
// =============================================================================

export type StreamingState = typeof streamingMachine extends {
  context: infer C
}
  ? C
  : never
