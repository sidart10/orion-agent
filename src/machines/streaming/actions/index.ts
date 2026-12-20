/**
 * Streaming Machine Actions - Barrel Export
 * Extracted from streamingMachine.ts (TD-007)
 *
 * Re-exports all action modules for use by the machine definition.
 */

// Message actions
export {
  addUserMessage,
  loadMessagesWithCleanup,
  startAssistantMessage,
  appendChunk,
  appendThinking,
  finalizeMessage,
  clearPendingUserMessage,
  discardFailedTurn,
} from './messages'

// Tool actions
export {
  addToolUse,
  completeToolUse,
  markToolsErrored,
  markToolsCancelled,
} from './tools'

// Permission actions
export {
  addPendingPermission,
  setToolAwaitingPermission,
  removePendingPermission,
  updateToolAfterPermission,
  addPermissionHistory,
  addPermissionMemoryHitHistory,
  markToolAsAutoAllowed,
} from './permissions'

// Activity stream actions
export {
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
} from './activity-stream'

// Subagent actions
export {
  addSubAgent,
  completeSubAgent,
  handleTaskStarted,
  handleTaskProgress,
  handleTaskNotification,
} from './subagents'

// Question actions
export {
  handleQuestionRequest,
  handleQuestionAdvance,
  handleQuestionBack,
  handleQuestionForward,
  handleQuestionResponse,
} from './questions'

// Queue actions (Message Queue Feature)
export {
  enqueueMessage,
  dequeueMessage,
  clearDequeuedContent,
  clearQueue,
  removeFromQueue,
  reorderQueue,
  requeueFailedMessage,
  markQueuePreservedOnError,
  clearQueuePreservedOnError,
} from './queue'

// Session/lifecycle actions
export {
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
} from './session'

// HTML stream actions (IMPL-033: Claude-only incremental canvas HTML streaming)
export {
  initHtmlStream,
  resetHtmlStream,
  abortHtmlStream,
  processHtmlStream,
} from './html-stream'

// CCW (Claude Code Workflows) actions
export {
  storeCcwEvent,
} from './ccw'

// CLI delegation actions (Phase 3-4: Unified Delegation Pipeline)
export { handleCliDelegation, handleDelegationComplete } from './delegations'
