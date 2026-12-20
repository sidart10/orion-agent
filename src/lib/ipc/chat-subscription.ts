/**
 * Chat Event Subscription
 *
 * Singleton event subscription system for Tauri chat events.
 * Handles event routing, ref counting, multi-session handler maps,
 * and React Strict Mode compatibility.
 *
 * Extracted from chat.ts - this module owns all mutable subscription state.
 *
 * TIGER-7: Multi-sidecar routing via conversationId in event payloads.
 * Conversation-routed subscriptions deliver events directly to the registered
 * handlers and drop events whose conversationId has no registered handler.
 *
 * A default ChatEventBuffer (buffers events until listeners are ready) is
 * created only when subscribeToChatEvents is called without an id. The
 * production caller (setupTauriEventSubscription in
 * src/lib/sdk/streaming-session/tauri-event-handlers.ts) always passes a
 * conversationId, so no buffer is on its delivery path.
 */

import { listen, UnlistenFn } from '@tauri-apps/api/event'
import { logger } from '@/lib/logger'
import { ChatEventBuffer } from './event-buffer'
import type {
  ChatEventHandlers,
  MessageStartEvent,
  MessageChunkEvent,
  ToolStartingEvent,
  ToolStartEvent,
  ToolCompleteEvent,
  ToolProgressEvent,
  ToolInputDeltaEvent,
  UsageUpdateEvent,
  ContextTokensEvent,
  SessionCompleteEvent,
  SessionCancelledEvent,
  SessionErrorEvent,
  PermissionRequestEvent,
  HookEvent,
  SubagentStartEvent,
  SubagentCompleteEvent,
  TaskStartedEvent,
  TaskProgressEvent,
  TaskNotificationEvent,
  RateLimitedEvent,
  BalanceWarningEvent,
  QuestionRequestEvent,
  ProjectContextChangeEvent,
  OrionFlowUpdateEvent,
  OrionQueueUpdateEvent,
  OrionLoopUpdateEvent,
  OrionAgentMessageEvent,
  OrionThoughtEvent,
  OrionToolCallEvent,
  OrionToolResultEvent,
  OrionProgressEvent,
  OrionMetadataEvent,
  OrionStdoutEvent,
  OrionCliOutputEvent,
  DelegationCompleteEvent,
  TaskPipelineUpdateEvent,
  ParaTaskProgressEvent,
  QueueUpdateEvent,
} from './chat-types'

// =============================================================================
// Event Name Constants (single source of truth for orion:// namespace)
// =============================================================================

export const CHAT_EVENT_NAMES = {
  // Core streaming events
  MESSAGE_START: 'orion://message/start',
  MESSAGE_CHUNK: 'orion://message/chunk',
  TOOL_STARTING: 'orion://tool/starting',
  TOOL_START: 'orion://tool/start',
  TOOL_COMPLETE: 'orion://tool/complete',
  TOOL_PROGRESS: 'orion://tool/progress',
  // IMPL-033: partial canvas tool-input JSON fragments (HTML streaming source)
  TOOL_INPUT_DELTA: 'orion://tool/input-delta',
  USAGE_UPDATE: 'orion://usage/update',
  CONTEXT_TOKENS: 'orion://context/tokens',
  SESSION_COMPLETE: 'orion://session/complete',
  SESSION_CANCELLED: 'orion://session/cancelled',
  SESSION_ERROR: 'orion://session/error',
  // Permission events (Epic A2)
  PERMISSION_REQUEST: 'orion://permission/request',
  // Hook events (Epic A5)
  HOOK_EVENT: 'orion://hook/event',
  // Subagent events (Epic A5)
  SUBAGENT_START: 'orion://subagent/start',
  SUBAGENT_COMPLETE: 'orion://subagent/complete',
  // Task progress events (Phase 3: Agent Robustness)
  TASK_STARTED: 'orion://task/started',
  TASK_PROGRESS: 'orion://task/progress',
  TASK_NOTIFICATION: 'orion://task/notification',
  // Rate limit events (Phase 4: Agent Robustness)
  RATE_LIMITED: 'orion://session/rate-limited',
  // Balance warning events (Phase 3: Billing Auto-Reload)
  BALANCE_WARNING: 'orion://billing/balance-warning',
  // Question events (AskUserQuestion)
  QUESTION_REQUEST: 'orion://question/request',
  // Project context change (Phase 5: auto-select project from chat)
  PROJECT_CONTEXT_CHANGE: 'orion://project/context-change',
  // AI-generated session title
  TITLE_GENERATED: 'orion://session/title-generated',
  // Phase 4: Plugin skills discovered for autocomplete
  PLUGIN_SKILLS_DISCOVERED: 'orion://plugin/skills-discovered',
  // Pi model switch events
  MODEL_CHANGE: 'orion://model/change',
  // Agent-bind resolution feedback (Stage D, PLAN-agent-picker-selection-fix)
  AGENT_BIND_RESULT: 'orion://agent/bind-result',
  // Project path invalidation (archived/deleted project)
  PROJECT_PATH_INVALIDATED: 'orion://project/path-invalidated',
  // CCW (Claude Code Workflows) events
  CCW_FLOW_UPDATE: 'orion://ccw/flow-update',
  CCW_QUEUE_UPDATE: 'orion://ccw/queue-update',
  CCW_LOOP_UPDATE: 'orion://ccw/loop-update',
  // F-003 IMPL-006: legacy `orion://ccw/cli-output` channel is RETIRED — Rust
  // no longer emits on it. CLI output arrives as `SidecarEvent::OrionCliOutput`
  // and emits on `orion://cli/output` below.
  // F-003: Orion CLI typed event channels (mirror Rust routing arms added
  // in IMPL-004 — see registry/routing.rs).
  ORION_CLI_AGENT_MESSAGE: 'orion://cli/agent-message',
  ORION_CLI_THOUGHT: 'orion://cli/thought',
  ORION_CLI_TOOL_CALL: 'orion://cli/tool-call',
  ORION_CLI_TOOL_RESULT: 'orion://cli/tool-result',
  ORION_CLI_PROGRESS: 'orion://cli/progress',
  ORION_CLI_METADATA: 'orion://cli/metadata',
  ORION_CLI_STDOUT: 'orion://cli/stdout',
  ORION_CLI_OUTPUT: 'orion://cli/output',
  DELEGATION_COMPLETE: 'orion://delegation/complete',
  // PARA Pipeline events (Plan F)
  TASK_PIPELINE_UPDATE: 'orion://task/pipeline-update',
  PARA_TASK_PROGRESS: 'orion://task/para-progress',
  QUEUE_UPDATE: 'orion://queue/update',
} as const

// =============================================================================
// Event Buffer (Singleton)
// Buffers events until listeners are ready; created only for subscriptions
// made without a session/conversation id.
// =============================================================================

let eventBuffer: ChatEventBuffer | null = null

/**
 * Get or create the singleton event buffer
 */
export function getEventBuffer(handlers: ChatEventHandlers): ChatEventBuffer {
  if (!eventBuffer) {
    eventBuffer = new ChatEventBuffer(handlers)
  }
  return eventBuffer
}

/**
 * Reset the event buffer (call during cleanup)
 */
export function resetEventBuffer(): void {
  if (eventBuffer) {
    eventBuffer.reset()
    eventBuffer = null
  }
}

// =============================================================================
// Event Subscription (Singleton)
// =============================================================================

// Singleton subscription state - survives React Strict Mode remounts
let globalSubscriptionPromise: Promise<() => void> | null = null
let globalUnsubscribe: (() => void) | null = null
let subscriptionRefCount = 0

// Multi-session handler registry (TIGER-7)
// Maps conversationId -> handlers for routing events to specific conversations
const conversationHandlers = new Map<string, ChatEventHandlers>()

// Legacy: sessionHandlers for backward compatibility
const sessionHandlers = new Map<string, ChatEventHandlers>()

/**
 * Get session handlers map (for testing) - legacy
 */
export function getSessionHandlers(): Map<string, ChatEventHandlers> {
  return sessionHandlers
}

/**
 * Get conversation handlers map (for testing) - TIGER-7
 */
export function getConversationHandlers(): Map<string, ChatEventHandlers> {
  return conversationHandlers
}

/**
 * Get current subscription ref count (for testing)
 * @returns Current ref count
 */
export function getSubscriptionRefCount(): number {
  return subscriptionRefCount
}

/**
 * Route an event to the appropriate handler(s)
 * TIGER-7: Routes based on conversationId in payload for multi-sidecar isolation
 * Legacy: Also supports sessionId routing for backward compatibility
 * Default: events without routing keys go to default buffer (if it exists)
 *
 * Routing priority:
 * 1. conversationId in payload -> route to conversationHandlers
 * 2. sessionId in payload -> route to sessionHandlers
 * 3. No routing key + default buffer exists -> route to buffer
 * 4. No routing key + no default buffer + multi-session mode -> drop event
 */
function routeEventToHandlers(eventType: string, payload: unknown): void {
  const conversationId = (payload as { conversationId?: string })?.conversationId
  const sessionId = (payload as { sessionId?: string })?.sessionId

  // TIGER-7: Multi-sidecar mode - route by conversationId (takes priority)
  if (conversationId && conversationHandlers.size > 0) {
    // Route to specific conversation handler
    const handlers = conversationHandlers.get(conversationId)
    if (handlers) {
      deliverEventToHandler(eventType, payload, handlers)
    } else {
      // Log dropped events for routing diagnostics (potential race condition)
      logger.warn(
        `[chat-subscription] EVENT DROPPED - no handler for conversation ${conversationId}`,
        { eventType, conversationId, registeredConversations: Array.from(conversationHandlers.keys()) }
      )
    }
    // If no handler for this conversationId, drop the event (isolation)
    return
  }

  // Legacy: Route by sessionId
  if (sessionId && sessionHandlers.size > 0) {
    const handlers = sessionHandlers.get(sessionId)
    if (handlers) {
      deliverEventToHandler(eventType, payload, handlers)
    } else {
      // Log dropped events for routing diagnostics
      logger.warn(
        `[chat-subscription] EVENT DROPPED - no handler for session ${sessionId}`,
        { eventType, sessionId, registeredSessions: Array.from(sessionHandlers.keys()) }
      )
    }
    // If no handler for this sessionId, drop the event (isolation)
    return
  }

  // Events without routing keys:
  // - If default buffer exists, route to it (backward compatible)
  // - Otherwise, drop event in multi-session mode (isolation)
  if (eventBuffer) {
    eventBuffer.push(eventType, payload)
  } else if (conversationId || sessionId) {
    // Log dropped events when no buffer or matching handler exists
    logger.warn(
      `[chat-subscription] EVENT DROPPED - no buffer and no matching handler`,
      { eventType, conversationId, sessionId }
    )
  }
}

/**
 * Deliver an event directly to a handler set
 */
function deliverEventToHandler(
  eventType: string,
  payload: unknown,
  handlers: ChatEventHandlers
): void {
  switch (eventType) {
    case 'orion://message/start':
      handlers.onMessageStart?.(payload as MessageStartEvent)
      break
    case 'orion://message/chunk':
      handlers.onMessageChunk?.(payload as MessageChunkEvent)
      break
    case 'orion://tool/starting':
      handlers.onToolStarting?.(payload as ToolStartingEvent)
      break
    case 'orion://tool/start':
      handlers.onToolStart?.(payload as ToolStartEvent)
      break
    case 'orion://tool/complete':
      handlers.onToolComplete?.(payload as ToolCompleteEvent)
      break
    case 'orion://tool/progress':
      handlers.onToolProgress?.(payload as ToolProgressEvent)
      break
    case 'orion://tool/input-delta':
      handlers.onToolInputDelta?.(payload as ToolInputDeltaEvent)
      break
    case 'orion://usage/update':
      handlers.onUsageUpdate?.(payload as UsageUpdateEvent)
      break
    case 'orion://context/tokens':
      handlers.onContextTokens?.(payload as ContextTokensEvent)
      break
    case 'orion://session/complete':
      handlers.onSessionComplete?.(payload as SessionCompleteEvent)
      break
    case 'orion://session/cancelled':
      handlers.onSessionCancelled?.(payload as SessionCancelledEvent)
      break
    case 'orion://session/error':
      handlers.onError?.(payload as SessionErrorEvent)
      break
    // Permission events (Epic A2)
    case 'orion://permission/request':
      handlers.onPermissionRequest?.(payload as PermissionRequestEvent)
      break
    // Hook events (Epic A5: Hooks Integration)
    case 'orion://hook/event':
      handlers.onHookEvent?.(payload as HookEvent)
      break
    // Subagent events (Epic A5: Subagents Integration)
    case 'orion://subagent/start':
      handlers.onSubagentStart?.(payload as SubagentStartEvent)
      break
    case 'orion://subagent/complete':
      handlers.onSubagentComplete?.(payload as SubagentCompleteEvent)
      break
    // Task progress events (Phase 3: Agent Robustness)
    case 'orion://task/started':
      handlers.onTaskStarted?.(payload as TaskStartedEvent)
      break
    case 'orion://task/progress':
      handlers.onTaskProgress?.(payload as TaskProgressEvent)
      break
    case 'orion://task/notification':
      handlers.onTaskNotification?.(payload as TaskNotificationEvent)
      break
    // Rate limit events (Phase 4: Agent Robustness)
    case 'orion://session/rate-limited':
      handlers.onRateLimited?.(payload as RateLimitedEvent)
      break
    // Balance warning events (Phase 3: Billing Auto-Reload)
    case 'orion://billing/balance-warning':
      handlers.onBalanceWarning?.(payload as BalanceWarningEvent)
      break
    // Question events (AskUserQuestion feature)
    case 'orion://question/request':
      handlers.onQuestionRequest?.(payload as QuestionRequestEvent)
      break
    // Project context change (Phase 5: auto-select from chat)
    case 'orion://project/context-change':
      handlers.onProjectContextChange?.(payload as ProjectContextChangeEvent)
      break
    // CCW (Claude Code Workflows) events — canonical `onOrion*Update`
    // handlers only. The Tauri channels `orion://ccw/{flow,queue,loop}-update`
    // are UNCHANGED per F-003b clarification #4 — the F-003b rename was on
    // the Rust variant name + JSON tag only (legacy tags retired 2026-06-11).
    case 'orion://ccw/flow-update':
      handlers.onOrionFlowUpdate?.(payload as OrionFlowUpdateEvent)
      break
    case 'orion://ccw/queue-update':
      handlers.onOrionQueueUpdate?.(payload as OrionQueueUpdateEvent)
      break
    case 'orion://ccw/loop-update':
      handlers.onOrionLoopUpdate?.(payload as OrionLoopUpdateEvent)
      break
    // F-003: Orion CLI typed event channels (mirror Rust OrionAgentMessage,
    // OrionThought, OrionToolCall, OrionToolResult, OrionProgress,
    // OrionMetadata, OrionStdout, OrionCliOutput variants added in IMPL-004).
    case 'orion://cli/agent-message':
      handlers.onOrionAgentMessage?.(payload as OrionAgentMessageEvent)
      break
    case 'orion://cli/thought':
      handlers.onOrionThought?.(payload as OrionThoughtEvent)
      break
    case 'orion://cli/tool-call':
      handlers.onOrionToolCall?.(payload as OrionToolCallEvent)
      break
    case 'orion://cli/tool-result':
      handlers.onOrionToolResult?.(payload as OrionToolResultEvent)
      break
    case 'orion://cli/progress':
      handlers.onOrionProgress?.(payload as OrionProgressEvent)
      break
    case 'orion://cli/metadata':
      handlers.onOrionMetadata?.(payload as OrionMetadataEvent)
      break
    case 'orion://cli/stdout':
      handlers.onOrionStdout?.(payload as OrionStdoutEvent)
      break
    case 'orion://cli/output':
      handlers.onOrionCliOutput?.(payload as OrionCliOutputEvent)
      break
    case 'orion://delegation/complete':
      handlers.onDelegationComplete?.(payload as DelegationCompleteEvent)
      break
    // PARA Pipeline events (Plan F)
    case 'orion://task/pipeline-update':
      handlers.onTaskPipelineUpdate?.(payload as TaskPipelineUpdateEvent)
      break
    case 'orion://task/para-progress':
      handlers.onParaTaskProgress?.(payload as ParaTaskProgressEvent)
      break
    case 'orion://queue/update':
      handlers.onQueueUpdate?.(payload as QueueUpdateEvent)
      break
  }
}

/**
 * Subscribe to chat events from Tauri backend
 * Uses orion:// namespace
 *
 * SINGLETON PATTERN: React Strict Mode causes useEffect to run twice.
 * This function uses a singleton to ensure Tauri listeners are only
 * registered ONCE, preventing duplicate events.
 *
 * TIGER-7: When conversationId is provided, events are delivered directly to
 * conversation-specific handlers for multi-sidecar isolation; an event whose
 * conversationId has no registered handler is dropped (logged as a warning).
 * Only without an id does this create the default ChatEventBuffer, which holds
 * events until the listeners are ready.
 *
 * @param handlers - Event handlers for different event types
 * @param conversationId - Optional conversation ID for multi-sidecar routing (TIGER-7)
 * @returns Cleanup function to unsubscribe
 */
export async function subscribeToChatEvents(
  handlers: ChatEventHandlers,
  sessionOrConversationId?: string
): Promise<() => void> {
  // TIGER-7: Register handlers for specific conversation/session
  // Register in BOTH maps for backward compatibility
  // - conversationHandlers: for TIGER-7 events with conversationId in payload
  // - sessionHandlers: for legacy events with sessionId in payload
  if (sessionOrConversationId) {
    conversationHandlers.set(sessionOrConversationId, handlers)
    sessionHandlers.set(sessionOrConversationId, handlers)
    logger.debug(`[chat-subscription] Registered handlers for session/conversation ${sessionOrConversationId}`)
  }

  // Increment ref count
  subscriptionRefCount++
  logger.debug(`[chat-subscription] subscribeToChatEvents called, refCount: ${subscriptionRefCount}`)

  // If already subscribed, just update the buffer handlers and return
  if (globalSubscriptionPromise) {
    logger.debug('[chat-subscription] Reusing existing subscription (React Strict Mode)')

    // For backward compatible mode (no sessionOrConversationId), update the default buffer
    if (!sessionOrConversationId) {
      const buffer = getEventBuffer(handlers)
      buffer.updateHandlers(handlers)
      buffer.setReady()
    }

    // Return a cleanup that decrements ref count and unregisters session/conversation
    return () => {
      // STABILITY FIX: Defer handler deletion to avoid React Strict Mode race.
      // Strict Mode unmounts then immediately remounts. If we delete handlers
      // synchronously, events arriving in the gap (before remount re-registers)
      // get silently dropped — including terminal events like 'complete'/'error'
      // that leave the XState machine stuck in 'streaming' forever.
      if (sessionOrConversationId) {
        setTimeout(() => {
          // Only delete if no new subscription re-registered with the same ID
          // (i.e., the remount already set fresh handlers — don't clobber them)
          const currentHandlers = conversationHandlers.get(sessionOrConversationId)
          if (currentHandlers === handlers) {
            conversationHandlers.delete(sessionOrConversationId)
            sessionHandlers.delete(sessionOrConversationId)
            logger.debug(`[chat-subscription] Deferred unregister for session/conversation ${sessionOrConversationId}`)
          }
        }, 0)
      }

      // FIX: Bounds check prevents refCount going negative (memory leak if cleanup called twice)
      subscriptionRefCount = Math.max(0, subscriptionRefCount - 1)
      logger.debug(`[chat-subscription] Cleanup called, refCount: ${subscriptionRefCount}`)
      // Only actually cleanup when ref count hits 0
      if (subscriptionRefCount <= 0 && globalUnsubscribe) {
        logger.debug('[chat-subscription] Actually cleaning up Tauri listeners (refCount is 0)')
        globalUnsubscribe()
        globalUnsubscribe = null
        globalSubscriptionPromise = null
        subscriptionRefCount = 0
        resetEventBuffer()
        conversationHandlers.clear()
        sessionHandlers.clear()
      }
    }
  }

  // First subscription - actually set up Tauri listeners
  logger.debug('[chat-subscription] First subscription - setting up Tauri listeners')

  globalSubscriptionPromise = (async () => {
    const unlisteners: UnlistenFn[] = []

    // Get or create buffer with handlers (only for backward compatible mode)
    // In multi-session mode (sessionOrConversationId provided), don't create a default buffer
    // This prevents events without routing keys from leaking to session-specific handlers
    const buffer = sessionOrConversationId ? null : getEventBuffer(handlers)

    // 43 event listeners total (one per CHAT_EVENT_NAMES entry — count drives the
    // characterization spec at tests/integration/chat/subscribe-characterization.spec.ts
    // AND tests/unit/lib/ipc/{chat-subscription,chat-question-events}.spec.ts;
    // bump TOTAL_EVENT_LISTENERS there in lockstep when this map changes):
    //   12 core: start, chunk, tool/starting, tool/start, tool/complete, tool/progress,
    //           tool/input-delta (IMPL-033), usage/update, context/tokens,
    //           session/complete, session/cancelled, session/error
    //   1 permission: request
    //   1 hook: hook/event
    //   2 subagent: subagent/start, subagent/complete
    //   1 question: question/request
    //   1 project: project/context-change
    //   1 path-invalidated: project/path-invalidated
    //   1 title: session/title-generated
    //   1 plugin-skills: plugin/skills-discovered
    //   1 rate-limited: session/rate-limited
    //   1 balance-warning: billing/balance-warning
    //   1 model-change: model/change
    //   1 agent-bind: agent/bind-result (Stage D, PLAN-agent-picker-selection-fix)
    //   1 delegation: delegation/complete
    //   3 ccw: ccw/flow-update, ccw/queue-update, ccw/loop-update
    //       (F-003 IMPL-006: ccw/cli-output channel RETIRED — all CLI output
    //        now flows through `orion://cli/output` via Rust serde alias)
    //   8 orion-cli (F-003): cli/agent-message, cli/thought, cli/tool-call,
    //       cli/tool-result, cli/progress, cli/metadata, cli/stdout, cli/output
    //   4 task: task/started, task/progress, task/notification, task/para-progress
    //   1 task-pipeline: task/pipeline-update
    //   1 queue: queue/update
    const events = Object.values(CHAT_EVENT_NAMES)

    // Register all listeners in parallel for speed
    const promises = events.map(async (name) => {
      logger.debug(`[chat-subscription] Setting up ${name} listener`)
      const unlisten = await listen(name, (event) => {
        const payload = (event as { payload: unknown }).payload
        // Route event based on sessionId in payload
        routeEventToHandlers(name, payload)
      })
      return unlisten
    })

    const unlistenFns = await Promise.all(promises)
    unlisteners.push(...unlistenFns)

    // NOW mark as ready and flush any buffered events (for backward compatible mode)
    buffer?.setReady()

    logger.debug('[chat-subscription] All event listeners ready, buffer flushed')

    // Store the actual cleanup function
    globalUnsubscribe = () => {
      logger.debug('[chat-subscription] Executing actual Tauri unsubscribe')
      unlisteners.forEach((unlisten) => unlisten())
    }

    return globalUnsubscribe
  })()

  await globalSubscriptionPromise

  // Return cleanup that uses ref counting
  return () => {
    // Unregister handlers from both maps
    if (sessionOrConversationId) {
      conversationHandlers.delete(sessionOrConversationId)
      sessionHandlers.delete(sessionOrConversationId)
      logger.debug(`[chat-subscription] Unregistered handlers for session/conversation ${sessionOrConversationId}`)
    }

    // FIX: Bounds check prevents refCount going negative (memory leak if cleanup called twice)
    subscriptionRefCount = Math.max(0, subscriptionRefCount - 1)
    logger.debug(`[chat-subscription] Cleanup called, refCount: ${subscriptionRefCount}`)
    // Only actually cleanup when ref count hits 0
    if (subscriptionRefCount <= 0 && globalUnsubscribe) {
      logger.debug('[chat-subscription] Actually cleaning up Tauri listeners (refCount is 0)')
      globalUnsubscribe()
      globalUnsubscribe = null
      globalSubscriptionPromise = null
      subscriptionRefCount = 0
      resetEventBuffer()
      conversationHandlers.clear()
      sessionHandlers.clear()
    }
  }
}

// =============================================================================
// HMR Cleanup (TIGER-7 Fix)
// =============================================================================

// Reset module state on HMR to prevent stale handlers during development
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    logger.debug('[chat-subscription] HMR dispose - cleaning up module state')

    // Clean up Tauri listeners
    if (globalUnsubscribe) {
      globalUnsubscribe()
    }

    // Reset all module-level state
    globalSubscriptionPromise = null
    globalUnsubscribe = null
    subscriptionRefCount = 0
    resetEventBuffer()
  })
}
