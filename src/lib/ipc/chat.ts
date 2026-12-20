/**
 * Chat IPC - Barrel Re-export
 *
 * This module re-exports all chat IPC types, commands, and subscription functions.
 * Existing imports from '@/lib/ipc/chat' continue to work unchanged.
 *
 * Decomposed into:
 * - chat-types.ts: Event interfaces and option types (pure types, zero runtime)
 * - chat-commands.ts: Tauri invoke wrappers (sendMessage, chatCancel, etc.)
 * - chat-subscription.ts: Event subscription, routing, and singleton state
 */

// Types (pure interfaces, zero runtime)
export type {
  // Core streaming events
  MessageStartEvent,
  MessageChunkEvent,
  ToolStartingEvent,
  ToolStartEvent,
  ToolCompleteEvent,
  SessionCompleteEvent,
  SessionErrorEvent,
  SessionCancelledEvent,
  UsageUpdateEvent,
  // Permission events (Epic A2)
  PermissionRequestEvent,
  // Hook and subagent events (Epic A5)
  HookEvent,
  SubagentStartEvent,
  SubagentCompleteEvent,
  // File checkpointing (Task 8)
  UserMessageTrackedEvent,
  RewindResult,
  RewindResultEvent,
  // Question events (AskUserQuestion)
  QuestionRequestEvent,
  // Options and handlers
  ChatQueryOptions,
  ChatEventHandlers,
  SendMessageOptions,
} from './chat-types'

// Commands (stateless Tauri invoke wrappers)
export {
  sendMessage,
  chatCancel,
  chatReady,
  stopBackgroundTask,
} from './chat-commands'

// Subscription (singleton state, event routing, ref counting)
export {
  CHAT_EVENT_NAMES,
  getEventBuffer,
  resetEventBuffer,
  getSessionHandlers,
  getConversationHandlers,
  getSubscriptionRefCount,
  subscribeToChatEvents,
} from './chat-subscription'
