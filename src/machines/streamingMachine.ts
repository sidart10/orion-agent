/**
 * Streaming State Machine - Backwards Compatibility Barrel
 * TD-007: Decomposed into src/machines/streaming/ module
 *
 * This file re-exports everything from the new modular location.
 * All consumers (components, hooks, tests) import from '@/machines/streamingMachine'
 * and this barrel ensures they continue to work without changes.
 *
 * New code should import directly from '@/machines/streaming' instead.
 */

// Re-export the machine and its input/state types
export { streamingMachine, type StreamingMachineInput, type StreamingState } from './streaming'

// Re-export context types
export { type StreamingContext, initialContext } from './streaming'

// Re-export event types
export type { StreamingEvent } from './streaming'

// Re-export domain types (used by components, hooks, etc.)
export type {
  ChatMessage,
  ToolUse,
  PermissionRequest,
  PermissionHistoryEntry,
  SessionInfo,
  ActiveQuestion,
} from './streaming'

// Re-export helpers
export { appendWithSpacing } from './streaming'
