/**
 * Mock factory for UseStreamingMachineReturn
 *
 * Centralizes default mock values so test files only override
 * the specific fields they care about. When new fields are added
 * to UseStreamingMachineReturn, only this file needs updating.
 *
 * @see src/hooks/useStreamingMachineWrapper.ts
 */

import { vi } from 'vitest'
import type { UseStreamingMachineReturn } from '@/hooks/useStreamingMachineWrapper'

/**
 * Creates a mock UseStreamingMachineReturn with sensible defaults.
 *
 * All function-type fields default to vi.fn().
 * All array-type fields default to [].
 * All boolean fields default to false.
 * All nullable fields default to null.
 * All number fields default to 0.
 * stateValue defaults to 'idle'.
 * currentThinking defaults to ''.
 *
 * @param overrides - Partial overrides for specific fields under test
 */
export function createMockStreamingMachineReturn(
  overrides?: Partial<UseStreamingMachineReturn>
): UseStreamingMachineReturn {
  return {
    // State
    stateValue: 'idle',
    messages: [],
    isStreaming: false,
    isSending: false,
    error: null,

    // Tool uses
    toolUses: [],

    // Session info
    session: null,
    isSessionReady: false,
    readySessionId: null,
    saveError: null,
    clearSaveError: vi.fn(),

    // Streaming state
    currentThinking: '',
    retryAttempt: 0,

    // Actions
    send: vi.fn(),
    cancel: vi.fn(),
    retry: vi.fn(),
    reset: vi.fn(),
    loadMessages: vi.fn(),

    // Permissions (Epic A2)
    pendingPermissions: [],
    respondToPermission: vi.fn(),

    // Activity stream
    activityStream: [],

    // Subagents (Epic A5)
    subAgents: [],
    lastAgentId: null,

    // Streaming output tokens
    streamingOutputTokens: 0,

    // Context window usage (Phase 2.5)
    contextInputTokens: 0,
    contextTokenBreakdown: null,

    // AskUserQuestion
    activeQuestion: null,
    respondToQuestion: vi.fn(),
    goBackQuestion: vi.fn(),
    goForwardQuestion: vi.fn(),

    // Message queue
    pendingMessages: [],
    queueSize: 0,
    isQueueFull: false,
    queueOverflow: false,
    clearQueue: vi.fn(),
    removeFromQueue: vi.fn(),
    queuePreservedOnError: false,

    // Compact Boundary (Phase 2: Session Resilience)
    lastCompactBoundary: null,

    // Compacting Status (Phase 2: Handle compacting status message)
    isCompacting: false,

    // Langfuse Feedback
    lastTraceId: null,

    // Phase 3: /clear async flow
    setPendingClear: vi.fn(),
    pendingClearCommand: false,

    // Phase 4: Rate limit info
    rateLimitInfo: null,

    // Phase 3 (Billing): Balance warning
    balanceWarning: null,

    // CCW workflow progress
    lastCcwEvent: undefined,

    // Streaming liveness watchdog
    showInactivityWarning: false,
    dismissInactivityWarning: vi.fn(),

    // Apply overrides last
    ...overrides,
  }
}
