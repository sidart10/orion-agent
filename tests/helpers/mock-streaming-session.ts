/**
 * Mock factory for StreamingSession
 *
 * Centralizes default mock values so test files only override
 * the specific fields they care about. When new methods are added
 * to StreamingSession, only this file needs updating.
 *
 * Eliminates Cluster 2: "getActorSnapshot is not a function" (~18 errors)
 * by ensuring all StreamingSession methods are present in the mock.
 *
 * @see src/lib/sdk/streaming-session.ts
 */

import { vi } from 'vitest'

/**
 * Options for creating a mock streaming session.
 */
export interface MockStreamingSessionOptions {
  /** Session ID (default: 'ses_mock') */
  sessionId?: string
  /** Conversation ID (default: 'conv_mock') */
  conversationId?: string
  /** Actor snapshot value state (default: 'idle') */
  actorSnapshotValue?: string
  /** SDK session ID (default: null) */
  sdkSessionId?: string | null
  /** Whether the session has an active request (default: false) */
  hasActiveRequest?: boolean
  /** Messages to include in snapshot context (default: []) */
  messages?: unknown[]
}

/**
 * Default XState actor snapshot returned by getSnapshot() and getActorSnapshot().
 */
function createDefaultSnapshot(options: MockStreamingSessionOptions = {}) {
  return {
    value: options.actorSnapshotValue ?? 'idle',
    context: {
      messages: options.messages ?? [],
      error: null,
      toolUses: [],
      session: null,
      currentThinking: '',
      retryAttempt: 0,
      pendingUserMessage: null,
      sdkSessionId: options.sdkSessionId ?? null,
      activityStream: [],
      pendingPermissions: [],
      activeQuestion: null,
      subAgents: [],
      lastAgentId: null,
      streamingOutputTokens: 0,
      contextInputTokens: 0,
      contextTokenBreakdown: null,
      messageQueue: [],
      queueOverflow: false,
      lastCompactBoundary: null,
      lastTraceId: null,
      pendingClearCommand: false,
      queuePreservedOnError: false,
    },
  }
}

/**
 * Creates a mock StreamingSession with sensible defaults.
 *
 * All method-type fields default to vi.fn().
 * The mock includes every public method on the real StreamingSession class,
 * preventing "X is not a function" errors in tests.
 *
 * @param options - Optional overrides for specific fields
 */
export function createMockStreamingSession(options: MockStreamingSessionOptions = {}) {
  const snapshot = createDefaultSnapshot(options)
  let sdkSessionId = options.sdkSessionId ?? null

  return {
    // Identity
    sessionId: options.sessionId ?? 'ses_mock',
    conversationId: options.conversationId ?? 'conv_mock',

    // Messaging
    send: vi.fn().mockResolvedValue('req_mock'),
    clearQueue: vi.fn(),
    removeFromQueue: vi.fn(),

    // State observation
    getSnapshot: vi.fn().mockReturnValue(snapshot),
    getActorSnapshot: vi.fn().mockReturnValue(snapshot),
    subscribe: vi.fn().mockImplementation((cb: (state: unknown) => void) => {
      cb(snapshot)
      return vi.fn() // unsubscribe
    }),

    // Session lifecycle
    destroy: vi.fn(),
    cancel: vi.fn().mockResolvedValue(undefined),
    retry: vi.fn(),
    reset: vi.fn(),

    // Message loading
    loadMessages: vi.fn(),
    restoreActivityStream: vi.fn(),
    restoreContextTokens: vi.fn(),

    // Session ID management
    setRuntimeIdentity: vi.fn(),
    setRuntimeSessionId: vi.fn().mockImplementation((id: string | null) => {
      sdkSessionId = id
    }),
    getRuntimeSessionId: vi.fn().mockImplementation(() => sdkSessionId),
    resetSdkSession: vi.fn().mockImplementation(() => {
      sdkSessionId = null
    }),

    // Configuration
    setProjectPath: vi.fn(),
    setAccessMode: vi.fn(),
    setModel: vi.fn(),
    setEffort: vi.fn(),
    setSessionType: vi.fn(),
    setActiveProjectName: vi.fn(),
    setOnboardingDisplayName: vi.fn(),
    setOnboardingCompletedSteps: vi.fn(),
    setAgentSlug: vi.fn(),
    setPendingClear: vi.fn(),

    // Request tracking
    hasActiveRequest: vi.fn().mockReturnValue(options.hasActiveRequest ?? false),
    getCurrentRequestId: vi.fn().mockReturnValue(null),

    // Permissions and questions
    sendPermissionResponse: vi.fn(),
    sendQuestionAdvance: vi.fn(),
    sendQuestionBack: vi.fn(),
    sendQuestionForward: vi.fn(),
    sendQuestionResponse: vi.fn(),

    // Serialization
    serialize: vi.fn().mockReturnValue({
      sessionId: options.sessionId ?? 'ses_mock',
      conversationId: options.conversationId ?? 'conv_mock',
      messages: [],
      sdkSessionId: null,
    }),

    // Timer management
    startIntermediateSaveTimer: vi.fn(),
    stopIntermediateSaveTimer: vi.fn(),
    performIntermediateSave: vi.fn().mockResolvedValue(undefined),
  }
}
