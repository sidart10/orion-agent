/**
 * useStreamingMachineWrapper Question Support Tests
 *
 * Phase 1: AskUserQuestion UI Wiring
 * TDD Implementation for exposing activeQuestion and respondToQuestion
 *
 * Test ID Convention: USMW-Q-{SEQ}
 *
 * @see src/hooks/useStreamingMachineWrapper.ts
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act, cleanup } from '@testing-library/react'

// =============================================================================
// Mocks
// =============================================================================

// Mock Tauri window detection
const mockTauriWindow = () => {
  Object.defineProperty(window, '__TAURI__', {
    value: {},
    writable: true,
    configurable: true,
  })
}

const clearTauriWindow = () => {
  delete (window as unknown as Record<string, unknown>).__TAURI__
}

// Mock StreamingSession with question support
const mockStreamingSessionSend = vi.fn().mockResolvedValue('req_mock_123')
let mockSnapshotValue: {
  value: string
  context: {
    messages: unknown[]
    error: Error | null
    toolUses: unknown[]
    session: unknown | null
    currentThinking: string
    retryAttempt: number
    pendingUserMessage: unknown | null
    sdkSessionId: string | null
    pendingPermissions: Map<string, unknown>
    activityStream: unknown[]
    subAgents: unknown[]
    lastAgentId: string | null
    streamingOutputTokens: number
    activeQuestion: {
      requestId: string
      conversationId: string
      questions: Array<{
        index: number
        question: string
        header: string
        options: Array<{ value: string; label: string; description?: string }>
        multiSelect: boolean
      }>
      currentIndex: number
      answers: Record<string, string>
    } | null
  }
} = {
  value: 'idle',
  context: {
    messages: [],
    error: null,
    toolUses: [],
    session: null,
    currentThinking: '',
    retryAttempt: 0,
    pendingUserMessage: null,
    sdkSessionId: null,
    pendingPermissions: new Map(),
    activityStream: [],
    subAgents: [],
    lastAgentId: null,
    streamingOutputTokens: 0,
    activeQuestion: null,
  },
}

const mockStreamingSessionGetSnapshot = vi.fn().mockImplementation(() => mockSnapshotValue)

// Track subscribed callbacks for testing state updates
let subscribedCallbacks: Array<(state: unknown) => void> = []
const mockStreamingSessionSubscribe = vi.fn().mockImplementation((callback: (state: unknown) => void) => {
  subscribedCallbacks.push(callback)
  callback(mockStreamingSessionGetSnapshot())
  return vi.fn(() => {
    subscribedCallbacks = subscribedCallbacks.filter(cb => cb !== callback)
  })
})

// Track question events sent to session
const mockSendQuestionResponse = vi.fn()
const mockSendQuestionAdvance = vi.fn()

const mockStreamingSessionDestroy = vi.fn()
const mockStreamingSessionCancel = vi.fn().mockResolvedValue(undefined)
const mockStreamingSessionRetry = vi.fn()
const mockStreamingSessionReset = vi.fn()
const mockStreamingSessionLoadMessages = vi.fn()
const mockStreamingSessionSetSdkSessionId = vi.fn()
const mockStreamingSessionHasActiveRequest = vi.fn().mockReturnValue(false)
const mockStreamingSessionGetCurrentRequestId = vi.fn().mockReturnValue(null)
const mockStreamingSessionSendPermissionResponse = vi.fn()
const mockStreamingSessionRestoreActivityStream = vi.fn()

class MockStreamingSession {
  sessionId: string
  conversationId: string

  constructor(sessionId: string, conversationId: string) {
    this.sessionId = sessionId
    this.conversationId = conversationId
  }

  send = mockStreamingSessionSend
  getSnapshot = mockStreamingSessionGetSnapshot
  subscribe = mockStreamingSessionSubscribe
  destroy = mockStreamingSessionDestroy
  hasActiveRequest = mockStreamingSessionHasActiveRequest
  getCurrentRequestId = mockStreamingSessionGetCurrentRequestId
  cancel = mockStreamingSessionCancel
  retry = mockStreamingSessionRetry
  reset = mockStreamingSessionReset
  loadMessages = mockStreamingSessionLoadMessages
  setRuntimeSessionId = mockStreamingSessionSetSdkSessionId
  setAccessMode = vi.fn()
  setModel = vi.fn()
  setEffort = vi.fn()
  setAgentSlug = vi.fn()
  setProjectPath = vi.fn()
  getRuntimeSessionId = vi.fn().mockReturnValue(null)
  resetSdkSession = vi.fn()
  sendPermissionResponse = mockStreamingSessionSendPermissionResponse
  restoreActivityStream = mockStreamingSessionRestoreActivityStream
  restoreContextTokens = vi.fn()
  getActorSnapshot = mockStreamingSessionGetSnapshot
  sendQuestionResponse = mockSendQuestionResponse
  sendQuestionAdvance = mockSendQuestionAdvance
  setSessionType = vi.fn()
  setActiveProjectName = vi.fn()
  setOnboardingDisplayName = vi.fn()
}

// Mock SessionManager
const mockGetOrCreateStreamingSession = vi.fn().mockImplementation(
  async (sessionId: string, conversationId: string) => {
    return new MockStreamingSession(sessionId, conversationId)
  }
)
const mockDestroyStreamingSession = vi.fn().mockResolvedValue(undefined)
const mockGetStreamingSession = vi.fn().mockReturnValue(undefined)

vi.mock('@/lib/sdk/session-manager', () => ({
  SessionManager: vi.fn().mockImplementation(function() { return {
    getOrCreateStreamingSession: mockGetOrCreateStreamingSession,
    destroyStreamingSession: mockDestroyStreamingSession,
    getStreamingSession: mockGetStreamingSession,
    getStreamingSessionCount: vi.fn().mockReturnValue(0),
  }; }),
  MAX_SESSIONS_PHASE1: 2,
}))

// Mock active session with conversationId already set
const mockActiveSession = {
  id: 'session-question-test',
  sdkSessionId: 'sdk_question_test',
  conversationId: 'conv_question_test',
  displayName: 'Question Test Session',
  type: 'adhoc' as const,
  lastActive: '2026-02-04T10:00:00Z',
  messageCount: 0,
  messages: [],
}

// Use globalThis for mutable state
declare global {
  // eslint-disable-next-line no-var
  var mockQuestionTestSessionState: {
    activeSession: typeof mockActiveSession | null
    activeSessionId: string | null
  }
}
globalThis.mockQuestionTestSessionState = {
  activeSession: null,
  activeSessionId: null,
}

// Mock session store
const mockUseSessionStore = Object.assign(
  vi.fn((selector?: (state: typeof globalThis.mockQuestionTestSessionState) => unknown) => {
    const state = globalThis.mockQuestionTestSessionState
    if (selector) {
      return selector(state)
    }
    return state
  }),
  {
    getState: () => globalThis.mockQuestionTestSessionState,
  }
)

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: mockUseSessionStore,
}))

// Mock IPC functions
const mockRespondToQuestionIpc = vi.fn().mockResolvedValue(undefined)
const mockRespondToQuestionBatchIpc = vi.fn().mockResolvedValue(undefined)
vi.mock('@/lib/ipc/question', () => ({
  respondToQuestion: mockRespondToQuestionIpc,
  respondToQuestionBatch: mockRespondToQuestionBatchIpc,
}))

// Mock permission IPC
vi.mock('@/lib/ipc/permission', () => ({
  respondToPermission: vi.fn().mockResolvedValue(undefined),
  saveToolMemory: vi.fn().mockResolvedValue(undefined),
}))

// Mock conversation IPC
vi.mock('@/lib/ipc/conversation', () => ({
  updateSdkSessionId: vi.fn().mockResolvedValue(undefined),
  updateConversationTitle: vi.fn().mockResolvedValue(undefined),
}))

// Mock Tauri invoke
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue([]),
}))

vi.mock('@/stores/chatSettingsStore', () => ({
  useChatSettingsStore: {
    getState: vi.fn().mockReturnValue({ accessMode: 'sandboxed', getAccessMode: () => 'sandboxed' }),
  },
}))


// =============================================================================
// Test Utilities
// =============================================================================

/**
 * Set the mock snapshot value and notify all subscribers
 */
function setMockSnapshot(newSnapshot: typeof mockSnapshotValue) {
  mockSnapshotValue = newSnapshot
  mockStreamingSessionGetSnapshot.mockReturnValue(newSnapshot)
  // Notify all subscribed callbacks
  subscribedCallbacks.forEach(cb => cb(newSnapshot))
}

/**
 * Create a mock ActiveQuestion for testing
 */
function createMockActiveQuestion(overrides: Partial<{
  requestId: string
  conversationId: string
  questions: Array<{
    index: number
    question: string
    header: string
    options: Array<{ value: string; label: string; description?: string }>
    multiSelect: boolean
  }>
  currentIndex: number
  answers: Record<string, string>
}> = {}) {
  return {
    requestId: 'req_question_123',
    conversationId: 'conv_question_test',
    questions: [{
      index: 0,
      question: 'Which environment should I deploy to?',
      header: 'Deployment Target',
      options: [
        { value: 'staging', label: 'Staging', description: 'Test environment' },
        { value: 'production', label: 'Production', description: 'Live environment' },
      ],
      multiSelect: false,
    }],
    currentIndex: 0,
    answers: {},
    ...overrides,
  }
}

// =============================================================================
// Test Suite
// =============================================================================

describe('useStreamingMachineWrapper Question Support', () => {
  beforeEach(() => {
    // Reset mocks
    vi.clearAllMocks()
    subscribedCallbacks = []

    // Reset snapshot to default
    mockSnapshotValue = {
      value: 'idle',
      context: {
        messages: [],
        error: null,
        toolUses: [],
        session: null,
        currentThinking: '',
        retryAttempt: 0,
        pendingUserMessage: null,
        sdkSessionId: null,
        pendingPermissions: new Map(),
        activityStream: [],
        subAgents: [],
        lastAgentId: null,
        streamingOutputTokens: 0,
        activeQuestion: null,
      },
    }
    mockStreamingSessionGetSnapshot.mockReturnValue(mockSnapshotValue)

    // Setup session state
    globalThis.mockQuestionTestSessionState = {
      activeSession: mockActiveSession,
      activeSessionId: mockActiveSession.id,
    }

    // Setup Tauri mock
    mockTauriWindow()
  })

  afterEach(() => {
    cleanup()
    clearTauriWindow()
  })

  describe('activeQuestion exposure', () => {
    it('USMW-Q-001: returns null when no question pending', async () => {
      // Import hook dynamically to ensure mocks are in place
      const { useStreamingMachineWrapper, _resetSessionManagerForTesting } = await import(
        '@/hooks/useStreamingMachineWrapper'
      )
      _resetSessionManagerForTesting()

      const { result } = renderHook(() => useStreamingMachineWrapper())

      // Wait for async setup
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 10))
      })

      // Verify activeQuestion is null when no question is pending
      expect(result.current.activeQuestion).toBeNull()
    })

    it('USMW-Q-002: returns question data when QUESTION_REQUEST received', async () => {
      const { useStreamingMachineWrapper, _resetSessionManagerForTesting } = await import(
        '@/hooks/useStreamingMachineWrapper'
      )
      _resetSessionManagerForTesting()

      const { result } = renderHook(() => useStreamingMachineWrapper())

      // Wait for async setup
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 10))
      })

      // Simulate QUESTION_REQUEST by updating the snapshot with activeQuestion
      const mockQuestion = createMockActiveQuestion()

      await act(async () => {
        setMockSnapshot({
          ...mockSnapshotValue,
          context: {
            ...mockSnapshotValue.context,
            activeQuestion: mockQuestion,
          },
        })
        await new Promise(resolve => setTimeout(resolve, 10))
      })

      // Verify activeQuestion is returned with correct data
      expect(result.current.activeQuestion).not.toBeNull()
      expect(result.current.activeQuestion?.requestId).toBe('req_question_123')
      expect(result.current.activeQuestion?.questions).toHaveLength(1)
      expect(result.current.activeQuestion?.questions[0].question).toBe(
        'Which environment should I deploy to?'
      )
      expect(result.current.activeQuestion?.currentIndex).toBe(0)
    })

    it('USMW-Q-003: clears activeQuestion after QUESTION_RESPONSE', async () => {
      const { useStreamingMachineWrapper, _resetSessionManagerForTesting } = await import(
        '@/hooks/useStreamingMachineWrapper'
      )
      _resetSessionManagerForTesting()

      const { result } = renderHook(() => useStreamingMachineWrapper())

      // Wait for async setup
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 10))
      })

      // First, set an active question
      const mockQuestion = createMockActiveQuestion()

      await act(async () => {
        setMockSnapshot({
          ...mockSnapshotValue,
          context: {
            ...mockSnapshotValue.context,
            activeQuestion: mockQuestion,
          },
        })
        await new Promise(resolve => setTimeout(resolve, 10))
      })

      expect(result.current.activeQuestion).not.toBeNull()

      // Now simulate the question being answered (cleared)
      await act(async () => {
        setMockSnapshot({
          ...mockSnapshotValue,
          context: {
            ...mockSnapshotValue.context,
            activeQuestion: null,
          },
        })
        await new Promise(resolve => setTimeout(resolve, 10))
      })

      // Verify activeQuestion is cleared
      expect(result.current.activeQuestion).toBeNull()
    })
  })

  describe('respondToQuestion function', () => {
    it('USMW-Q-004: calls batch IPC for single-question flow', async () => {
      const { useStreamingMachineWrapper, _resetSessionManagerForTesting } = await import(
        '@/hooks/useStreamingMachineWrapper'
      )
      _resetSessionManagerForTesting()

      const { result } = renderHook(() => useStreamingMachineWrapper())

      // Wait for async setup
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 10))
      })

      // Set an active question (single question — isLastQuestion = true)
      const mockQuestion = createMockActiveQuestion()

      await act(async () => {
        setMockSnapshot({
          ...mockSnapshotValue,
          context: {
            ...mockSnapshotValue.context,
            activeQuestion: mockQuestion,
          },
        })
        await new Promise(resolve => setTimeout(resolve, 10))
      })

      // Call respondToQuestion with a selection
      await act(async () => {
        await result.current.respondToQuestion({
          requestId: 'req_question_123',
          selectedValues: ['staging'],
        })
      })

      // Single question uses batch IPC (backward compatible — same Rust command)
      expect(mockRespondToQuestionBatchIpc).toHaveBeenCalledWith(
        'conv_question_test',
        'req_question_123',
        { 'Which environment should I deploy to?': 'Staging' },
      )
    })

    it('USMW-Q-005: sends QUESTION_RESPONSE to machine after batch IPC', async () => {
      const { useStreamingMachineWrapper, _resetSessionManagerForTesting } = await import(
        '@/hooks/useStreamingMachineWrapper'
      )
      _resetSessionManagerForTesting()

      const { result } = renderHook(() => useStreamingMachineWrapper())

      // Wait for async setup
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 10))
      })

      // Set an active question
      const mockQuestion = createMockActiveQuestion()

      await act(async () => {
        setMockSnapshot({
          ...mockSnapshotValue,
          context: {
            ...mockSnapshotValue.context,
            activeQuestion: mockQuestion,
          },
        })
        await new Promise(resolve => setTimeout(resolve, 10))
      })

      // Call respondToQuestion
      await act(async () => {
        await result.current.respondToQuestion({
          requestId: 'req_question_123',
          selectedValues: ['production'],
        })
      })

      // Verify QUESTION_RESPONSE was sent to the machine with all answers
      expect(mockSendQuestionResponse).toHaveBeenCalledWith(
        'req_question_123',
        { 'Which environment should I deploy to?': 'Production' },
        false
      )
    })

    it('USMW-Q-006: handles IPC errors gracefully', async () => {
      const { useStreamingMachineWrapper, _resetSessionManagerForTesting } = await import(
        '@/hooks/useStreamingMachineWrapper'
      )
      _resetSessionManagerForTesting()

      // Make batch IPC fail (single-question flow now uses batch IPC)
      mockRespondToQuestionBatchIpc.mockRejectedValueOnce(new Error('IPC connection failed'))

      const { result } = renderHook(() => useStreamingMachineWrapper())

      // Wait for async setup
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 10))
      })

      // Set an active question
      const mockQuestion = createMockActiveQuestion()

      await act(async () => {
        setMockSnapshot({
          ...mockSnapshotValue,
          context: {
            ...mockSnapshotValue.context,
            activeQuestion: mockQuestion,
          },
        })
        await new Promise(resolve => setTimeout(resolve, 10))
      })

      // Call respondToQuestion - should not throw despite IPC error
      await expect(
        act(async () => {
          await result.current.respondToQuestion({
            requestId: 'req_question_123',
            selectedValues: ['staging'],
          })
        })
      ).rejects.toThrow('IPC connection failed')
    })
  })

  describe('multi-question flow', () => {
    it('USMW-Q-007: non-last question advances without IPC', async () => {
      const { useStreamingMachineWrapper, _resetSessionManagerForTesting } = await import(
        '@/hooks/useStreamingMachineWrapper'
      )
      _resetSessionManagerForTesting()

      const { result } = renderHook(() => useStreamingMachineWrapper())

      // Wait for async setup
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 10))
      })

      // Set a multi-question flow (currentIndex = 1, not last of 3)
      const multiQuestion = createMockActiveQuestion({
        questions: [
          {
            index: 0,
            question: 'Select region',
            header: 'Region',
            options: [
              { value: 'us-east', label: 'US East' },
              { value: 'eu-west', label: 'EU West' },
            ],
            multiSelect: false,
          },
          {
            index: 1,
            question: 'Select instance type',
            header: 'Instance',
            options: [
              { value: 'small', label: 'Small' },
              { value: 'medium', label: 'Medium' },
              { value: 'large', label: 'Large' },
            ],
            multiSelect: false,
          },
          {
            index: 2,
            question: 'Enable monitoring?',
            header: 'Monitoring',
            options: [
              { value: 'yes', label: 'Yes' },
              { value: 'no', label: 'No' },
            ],
            multiSelect: false,
          },
        ],
        currentIndex: 1, // Second question (0-indexed), not last
        answers: { 'Select region': 'US East' }, // First question already answered
      })

      await act(async () => {
        setMockSnapshot({
          ...mockSnapshotValue,
          context: {
            ...mockSnapshotValue.context,
            activeQuestion: multiQuestion,
          },
        })
        await new Promise(resolve => setTimeout(resolve, 10))
      })

      // Verify the current question is the second one
      expect(result.current.activeQuestion?.currentIndex).toBe(1)

      // Answer Q2 (not last)
      await act(async () => {
        await result.current.respondToQuestion({
          requestId: 'req_question_123',
          selectedValues: ['medium'],
        })
      })

      // Should advance, not call IPC
      expect(mockRespondToQuestionIpc).not.toHaveBeenCalled()
      expect(mockRespondToQuestionBatchIpc).not.toHaveBeenCalled()
      expect(mockSendQuestionAdvance).toHaveBeenCalledWith(
        'req_question_123',
        'Select instance type',
        'Medium',
      )
    })

    it('USMW-Q-008: first of 2 questions advances via QUESTION_ADVANCE', async () => {
      const { useStreamingMachineWrapper, _resetSessionManagerForTesting } = await import(
        '@/hooks/useStreamingMachineWrapper'
      )
      _resetSessionManagerForTesting()

      const { result } = renderHook(() => useStreamingMachineWrapper())

      // Wait for async setup
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 10))
      })

      // Start with first question (not last — 2 questions total)
      const multiQuestion = createMockActiveQuestion({
        questions: [
          {
            index: 0,
            question: 'First question?',
            header: 'Q1',
            options: [{ value: 'a', label: 'Option A' }],
            multiSelect: false,
          },
          {
            index: 1,
            question: 'Second question?',
            header: 'Q2',
            options: [{ value: 'b', label: 'Option B' }],
            multiSelect: false,
          },
        ],
        currentIndex: 0,
        answers: {},
      })

      await act(async () => {
        setMockSnapshot({
          ...mockSnapshotValue,
          context: {
            ...mockSnapshotValue.context,
            activeQuestion: multiQuestion,
          },
        })
        await new Promise(resolve => setTimeout(resolve, 10))
      })

      // Verify first question is shown
      expect(result.current.activeQuestion?.currentIndex).toBe(0)
      expect(result.current.activeQuestion?.questions.length).toBe(2)

      // Answer first question (not last → advance)
      await act(async () => {
        await result.current.respondToQuestion({
          requestId: 'req_question_123',
          selectedValues: ['a'],
        })
      })

      // Should advance (not complete)
      expect(mockSendQuestionAdvance).toHaveBeenCalledWith(
        'req_question_123',
        'First question?',
        'Option A',
      )
      // No IPC and no QUESTION_RESPONSE until last question
      expect(mockRespondToQuestionBatchIpc).not.toHaveBeenCalled()
      expect(mockSendQuestionResponse).not.toHaveBeenCalled()
    })
  })

  describe('edge cases', () => {
    it('USMW-Q-009: throws error when respondToQuestion called without active question', async () => {
      const { useStreamingMachineWrapper, _resetSessionManagerForTesting } = await import(
        '@/hooks/useStreamingMachineWrapper'
      )
      _resetSessionManagerForTesting()

      const { result } = renderHook(() => useStreamingMachineWrapper())

      // Wait for async setup
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 10))
      })

      // No active question set
      expect(result.current.activeQuestion).toBeNull()

      // Call respondToQuestion - should throw
      await expect(
        act(async () => {
          await result.current.respondToQuestion({
            requestId: 'req_nonexistent',
            selectedValues: ['value'],
          })
        })
      ).rejects.toThrow('No active question to respond to')
    })

    it('USMW-Q-010: skip sends batch IPC with empty answers and completes', async () => {
      const { useStreamingMachineWrapper, _resetSessionManagerForTesting } = await import(
        '@/hooks/useStreamingMachineWrapper'
      )
      _resetSessionManagerForTesting()

      const { result } = renderHook(() => useStreamingMachineWrapper())

      // Wait for async setup
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 10))
      })

      // Set an active question (single question)
      const mockQuestion = createMockActiveQuestion()

      await act(async () => {
        setMockSnapshot({
          ...mockSnapshotValue,
          context: {
            ...mockSnapshotValue.context,
            activeQuestion: mockQuestion,
          },
        })
        await new Promise(resolve => setTimeout(resolve, 10))
      })

      // Skip the question
      await act(async () => {
        await result.current.respondToQuestion({
          requestId: 'req_question_123',
          selectedValues: [],
          skipped: true,
        })
      })

      // Skip sends batch IPC with empty string for skipped question
      expect(mockRespondToQuestionBatchIpc).toHaveBeenCalledWith(
        'conv_question_test',
        'req_question_123',
        { 'Which environment should I deploy to?': '' },
      )

      // Verify QUESTION_RESPONSE was sent with skipped flag
      expect(mockSendQuestionResponse).toHaveBeenCalledWith(
        'req_question_123',
        { 'Which environment should I deploy to?': '' },
        true
      )
    })
  })
})
