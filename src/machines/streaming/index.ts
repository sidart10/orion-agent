/**
 * Streaming Machine Module - Barrel Export
 * TD-007: Decomposed from monolithic streamingMachine.ts
 *
 * This module exports everything consumers need from the streaming machine.
 */

// Core machine
export { streamingMachine, type StreamingMachineInput, type StreamingState } from './machine'

// Context
export { type StreamingContext, initialContext } from './context'

// Events
export type { StreamingEvent } from './events'

// Types
export type {
  ChatMessage,
  ToolUse,
  PermissionRequest,
  PermissionHistoryEntry,
  SessionInfo,
  ActiveQuestion,
} from './types'

// Helpers
export { appendWithSpacing } from './helpers'

// Actions (re-exported for testing or direct use)
export * from './actions'
