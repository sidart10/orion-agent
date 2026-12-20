/**
 * useStreamingMachineWrapper Multi-Question Flow Tests
 *
 * TDD RED Phase: Tests for the multi-question advancement flow.
 * When Claude sends multiple questions, the wrapper hook should:
 * - Advance (not complete) for non-last questions via QUESTION_ADVANCE
 * - Send batch IPC only on the final question
 * - Handle skip mid-sequence by sending accumulated + empty for remaining
 *
 * Test ID Convention: USMW-MQ-{SEQ}
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act, cleanup } from '@testing-library/react'

// =============================================================================
// Mocks (same pattern as useStreamingMachineWrapper-question.spec.ts)
// =============================================================================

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

const mockStreamingSessionSend = vi.fn().mockResolvedValue('req_mock_123')
let mockSnapshotValue: {
  value: string
  context: Record<string, unknown>
}
const mockStreamingSessionGetSnapshot = vi.fn().mockImplementation(() => mockSnapshotValue)

let subscribedCallbacks: Array<(state: unknown) => void> = []
const mockStreamingSessionSubscribe = vi.fn().mockImplementation((callback: (state: unknown) => void) => {
  subscribedCallbacks.push(callback)
  callback(mockStreamingSessionGetSnapshot())
  return vi.fn(() => {
    subscribedCallbacks = subscribedCallbacks.filter(cb => cb !== callback)
  })
})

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

const mockGetOrCreateStreamingSession = vi.fn().mockImplementation(
  async (sessionId: string, conversationId: string) => {
    return new MockStreamingSession(sessionId, conversationId)
  },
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

const mockActiveSession = {
  id: 'session-mq-test',
  sdkSessionId: 'sdk_mq_test',
  conversationId: 'conv_mq_test',
  displayName: 'Multi-Q Test Session',
  type: 'adhoc' as const,
  lastActive: '2026-02-09T10:00:00Z',
  messageCount: 0,
  messages: [],
}

declare global {
  // eslint-disable-next-line no-var
  var mockMqTestSessionState: {
    activeSession: typeof mockActiveSession | null
    activeSessionId: string | null
  }
}
globalThis.mockMqTestSessionState = {
  activeSession: null,
  activeSessionId: null,
}

const mockUseSessionStore = Object.assign(
  vi.fn((selector?: (state: typeof globalThis.mockMqTestSessionState) => unknown) => {
    const state = globalThis.mockMqTestSessionState
    if (selector) {
      return selector(state)
    }
    return state
  }),
  {
    getState: () => globalThis.mockMqTestSessionState,
  },
)

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: mockUseSessionStore,
}))

// Mock IPC functions — both single and batch
const mockRespondToQuestionIpc = vi.fn().mockResolvedValue(undefined)
const mockRespondToQuestionBatchIpc = vi.fn().mockResolvedValue(undefined)
vi.mock('@/lib/ipc/question', () => ({
  respondToQuestion: mockRespondToQuestionIpc,
  respondToQuestionBatch: mockRespondToQuestionBatchIpc,
}))

vi.mock('@/lib/ipc/permission', () => ({
  respondToPermission: vi.fn().mockResolvedValue(undefined),
  saveToolMemory: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('@/lib/ipc/conversation', () => ({
  updateSdkSessionId: vi.fn().mockResolvedValue(undefined),
  updateConversationTitle: vi.fn().mockResolvedValue(undefined),
}))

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

const defaultContext = () => ({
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
})

function setMockSnapshot(newSnapshot: typeof mockSnapshotValue) {
  mockSnapshotValue = newSnapshot
  mockStreamingSessionGetSnapshot.mockReturnValue(newSnapshot)
  subscribedCallbacks.forEach((cb) => cb(newSnapshot))
}

function createMultiQuestion(currentIndex = 0, answers: Record<string, string> = {}) {
  return {
    requestId: 'req_mq_123',
    conversationId: 'conv_mq_test',
    questions: [
      {
        index: 0,
        question: 'Pick a color?',
        header: 'Color',
        options: [
          { value: 'red', label: 'Red' },
          { value: 'blue', label: 'Blue' },
        ],
        multiSelect: false,
      },
      {
        index: 1,
        question: 'Pick a size?',
        header: 'Size',
        options: [
          { value: 'small', label: 'Small' },
          { value: 'large', label: 'Large' },
        ],
        multiSelect: false,
      },
      {
        index: 2,
        question: 'Pick a material?',
        header: 'Material',
        options: [
          { value: 'cotton', label: 'Cotton' },
          { value: 'silk', label: 'Silk' },
        ],
        multiSelect: false,
      },
    ],
    currentIndex,
    answers,
    status: 'pending' as const,
  }
}

// =============================================================================
// Test Suite
// =============================================================================

describe('useStreamingMachineWrapper Multi-Question Flow', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    subscribedCallbacks = []

    mockSnapshotValue = {
      value: 'idle',
      context: defaultContext(),
    }
    mockStreamingSessionGetSnapshot.mockReturnValue(mockSnapshotValue)

    globalThis.mockMqTestSessionState = {
      activeSession: mockActiveSession,
      activeSessionId: mockActiveSession.id,
    }

    mockTauriWindow()
  })

  afterEach(() => {
    cleanup()
    clearTauriWindow()
  })

  describe('non-last question advances without IPC', () => {
    it('USMW-MQ-001: answering first of 3 questions sends QUESTION_ADVANCE, not IPC', async () => {
      const { useStreamingMachineWrapper, _resetSessionManagerForTesting } = await import(
        '@/hooks/useStreamingMachineWrapper'
      )
      _resetSessionManagerForTesting()

      const { result } = renderHook(() => useStreamingMachineWrapper())
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10))
      })

      // Set multi-question at index 0 (first question)
      const mq = createMultiQuestion(0, {})
      await act(async () => {
        setMockSnapshot({
          ...mockSnapshotValue,
          context: { ...defaultContext(), activeQuestion: mq },
        })
        await new Promise((resolve) => setTimeout(resolve, 10))
      })

      // Answer Q1
      await act(async () => {
        await result.current.respondToQuestion({
          requestId: 'req_mq_123',
          selectedValues: ['red'],
        })
      })

      // Should NOT call any IPC (neither single nor batch)
      expect(mockRespondToQuestionIpc).not.toHaveBeenCalled()
      expect(mockRespondToQuestionBatchIpc).not.toHaveBeenCalled()

      // Should call sendQuestionAdvance on the session
      expect(mockSendQuestionAdvance).toHaveBeenCalledWith(
        'req_mq_123',
        'Pick a color?',
        'Red', // label, not value
      )

      // Should NOT call sendQuestionResponse (that's for final/skip only)
      expect(mockSendQuestionResponse).not.toHaveBeenCalled()
    })

    it('USMW-MQ-002: answering second of 3 questions also advances without IPC', async () => {
      const { useStreamingMachineWrapper, _resetSessionManagerForTesting } = await import(
        '@/hooks/useStreamingMachineWrapper'
      )
      _resetSessionManagerForTesting()

      const { result } = renderHook(() => useStreamingMachineWrapper())
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10))
      })

      // Set multi-question at index 1 (second question, first already answered)
      const mq = createMultiQuestion(1, { 'Pick a color?': 'Red' })
      await act(async () => {
        setMockSnapshot({
          ...mockSnapshotValue,
          context: { ...defaultContext(), activeQuestion: mq },
        })
        await new Promise((resolve) => setTimeout(resolve, 10))
      })

      // Answer Q2
      await act(async () => {
        await result.current.respondToQuestion({
          requestId: 'req_mq_123',
          selectedValues: ['large'],
        })
      })

      // Still no IPC
      expect(mockRespondToQuestionIpc).not.toHaveBeenCalled()
      expect(mockRespondToQuestionBatchIpc).not.toHaveBeenCalled()

      // Advance sent
      expect(mockSendQuestionAdvance).toHaveBeenCalledWith(
        'req_mq_123',
        'Pick a size?',
        'Large',
      )
    })
  })

  describe('last question triggers batch IPC', () => {
    it('USMW-MQ-003: answering last question sends batch IPC with all answers', async () => {
      const { useStreamingMachineWrapper, _resetSessionManagerForTesting } = await import(
        '@/hooks/useStreamingMachineWrapper'
      )
      _resetSessionManagerForTesting()

      const { result } = renderHook(() => useStreamingMachineWrapper())
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10))
      })

      // Set multi-question at index 2 (last question, Q1 and Q2 already answered)
      const mq = createMultiQuestion(2, {
        'Pick a color?': 'Red',
        'Pick a size?': 'Large',
      })
      await act(async () => {
        setMockSnapshot({
          ...mockSnapshotValue,
          context: { ...defaultContext(), activeQuestion: mq },
        })
        await new Promise((resolve) => setTimeout(resolve, 10))
      })

      // Answer Q3 (the last one)
      await act(async () => {
        await result.current.respondToQuestion({
          requestId: 'req_mq_123',
          selectedValues: ['silk'],
        })
      })

      // Should call batch IPC with ALL answers (accumulated + final)
      expect(mockRespondToQuestionBatchIpc).toHaveBeenCalledWith(
        'conv_mq_test',
        'req_mq_123',
        {
          'Pick a color?': 'Red',
          'Pick a size?': 'Large',
          'Pick a material?': 'Silk',
        },
      )

      // Should NOT call single IPC
      expect(mockRespondToQuestionIpc).not.toHaveBeenCalled()

      // Should send QUESTION_RESPONSE to complete the flow
      expect(mockSendQuestionResponse).toHaveBeenCalledWith(
        'req_mq_123',
        {
          'Pick a color?': 'Red',
          'Pick a size?': 'Large',
          'Pick a material?': 'Silk',
        },
        false,
      )
    })
  })

  describe('single question backward compatibility', () => {
    it('USMW-MQ-004: single-question flow sends batch IPC immediately', async () => {
      const { useStreamingMachineWrapper, _resetSessionManagerForTesting } = await import(
        '@/hooks/useStreamingMachineWrapper'
      )
      _resetSessionManagerForTesting()

      const { result } = renderHook(() => useStreamingMachineWrapper())
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10))
      })

      // Single question
      const sq = {
        requestId: 'req_single',
        conversationId: 'conv_mq_test',
        questions: [
          {
            index: 0,
            question: 'Continue?',
            header: 'Confirm',
            options: [
              { value: 'yes', label: 'Yes' },
              { value: 'no', label: 'No' },
            ],
            multiSelect: false,
          },
        ],
        currentIndex: 0,
        answers: {},
        status: 'pending' as const,
      }

      await act(async () => {
        setMockSnapshot({
          ...mockSnapshotValue,
          context: { ...defaultContext(), activeQuestion: sq },
        })
        await new Promise((resolve) => setTimeout(resolve, 10))
      })

      // Answer the only question
      await act(async () => {
        await result.current.respondToQuestion({
          requestId: 'req_single',
          selectedValues: ['yes'],
        })
      })

      // isLastQuestion = true (index 0, length 1), so batch IPC fires
      expect(mockRespondToQuestionBatchIpc).toHaveBeenCalledWith(
        'conv_mq_test',
        'req_single',
        { 'Continue?': 'Yes' },
      )

      // QUESTION_RESPONSE sent to complete
      expect(mockSendQuestionResponse).toHaveBeenCalledWith(
        'req_single',
        { 'Continue?': 'Yes' },
        false,
      )

      // No advance event for single question
      expect(mockSendQuestionAdvance).not.toHaveBeenCalled()
    })
  })

  describe('skip mid-sequence', () => {
    it('USMW-MQ-005: skip at Q2 sends accumulated answers + empty for remaining', async () => {
      const { useStreamingMachineWrapper, _resetSessionManagerForTesting } = await import(
        '@/hooks/useStreamingMachineWrapper'
      )
      _resetSessionManagerForTesting()

      const { result } = renderHook(() => useStreamingMachineWrapper())
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10))
      })

      // At question 2 (index 1), Q1 already answered
      const mq = createMultiQuestion(1, { 'Pick a color?': 'Red' })
      await act(async () => {
        setMockSnapshot({
          ...mockSnapshotValue,
          context: { ...defaultContext(), activeQuestion: mq },
        })
        await new Promise((resolve) => setTimeout(resolve, 10))
      })

      // Skip
      await act(async () => {
        await result.current.respondToQuestion({
          requestId: 'req_mq_123',
          selectedValues: [],
          skipped: true,
        })
      })

      // Should call batch IPC with accumulated + empty for remaining
      expect(mockRespondToQuestionBatchIpc).toHaveBeenCalledWith(
        'conv_mq_test',
        'req_mq_123',
        {
          'Pick a color?': 'Red',
          'Pick a size?': '',
          'Pick a material?': '',
        },
      )

      // Should send QUESTION_RESPONSE with skipped: true
      expect(mockSendQuestionResponse).toHaveBeenCalledWith(
        'req_mq_123',
        {
          'Pick a color?': 'Red',
          'Pick a size?': '',
          'Pick a material?': '',
        },
        true,
      )
    })
  })

  describe('custom value handling (Bug 1)', () => {
    it('USMW-MQ-006: custom value is used as answer when provided on non-last question', async () => {
      const { useStreamingMachineWrapper, _resetSessionManagerForTesting } = await import(
        '@/hooks/useStreamingMachineWrapper'
      )
      _resetSessionManagerForTesting()

      const { result } = renderHook(() => useStreamingMachineWrapper())
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10))
      })

      // Set multi-question at index 0
      const mq = createMultiQuestion(0, {})
      await act(async () => {
        setMockSnapshot({
          ...mockSnapshotValue,
          context: { ...defaultContext(), activeQuestion: mq },
        })
        await new Promise((resolve) => setTimeout(resolve, 10))
      })

      // Answer Q1 with custom value (user typed "Other: Purple")
      await act(async () => {
        await result.current.respondToQuestion({
          requestId: 'req_mq_123',
          selectedValues: [],
          customValue: 'Purple',
        })
      })

      // sendQuestionAdvance should use the custom value, not empty string
      expect(mockSendQuestionAdvance).toHaveBeenCalledWith(
        'req_mq_123',
        'Pick a color?',
        'Purple',
      )
    })

    it('USMW-MQ-007: custom value is used as answer when provided on last question', async () => {
      const { useStreamingMachineWrapper, _resetSessionManagerForTesting } = await import(
        '@/hooks/useStreamingMachineWrapper'
      )
      _resetSessionManagerForTesting()

      const { result } = renderHook(() => useStreamingMachineWrapper())
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10))
      })

      // Set multi-question at index 2 (last question)
      const mq = createMultiQuestion(2, {
        'Pick a color?': 'Red',
        'Pick a size?': 'Large',
      })
      await act(async () => {
        setMockSnapshot({
          ...mockSnapshotValue,
          context: { ...defaultContext(), activeQuestion: mq },
        })
        await new Promise((resolve) => setTimeout(resolve, 10))
      })

      // Answer Q3 with custom value
      await act(async () => {
        await result.current.respondToQuestion({
          requestId: 'req_mq_123',
          selectedValues: [],
          customValue: 'Linen',
        })
      })

      // Batch IPC should include the custom value for the last question
      expect(mockRespondToQuestionBatchIpc).toHaveBeenCalledWith(
        'conv_mq_test',
        'req_mq_123',
        {
          'Pick a color?': 'Red',
          'Pick a size?': 'Large',
          'Pick a material?': 'Linen',
        },
      )
    })
  })

  describe('IPC error recovery (Medium Issue 4)', () => {
    it('USMW-MQ-009: IPC failure on last question re-throws error without corrupting state', async () => {
      const { useStreamingMachineWrapper, _resetSessionManagerForTesting } = await import(
        '@/hooks/useStreamingMachineWrapper'
      )
      _resetSessionManagerForTesting()

      const { result } = renderHook(() => useStreamingMachineWrapper())
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10))
      })

      // Set multi-question at index 2 (last question)
      const mq = createMultiQuestion(2, {
        'Pick a color?': 'Red',
        'Pick a size?': 'Large',
      })
      await act(async () => {
        setMockSnapshot({
          ...mockSnapshotValue,
          context: { ...defaultContext(), activeQuestion: mq },
        })
        await new Promise((resolve) => setTimeout(resolve, 10))
      })

      // Make batch IPC fail
      mockRespondToQuestionBatchIpc.mockRejectedValueOnce(new Error('IPC transport error'))

      // Answer last question — should throw the IPC error
      await expect(
        act(async () => {
          await result.current.respondToQuestion({
            requestId: 'req_mq_123',
            selectedValues: ['silk'],
          })
        }),
      ).rejects.toThrow('IPC transport error')

      // sendQuestionResponse should NOT have been called (IPC failed before it)
      expect(mockSendQuestionResponse).not.toHaveBeenCalled()
    })

    it('USMW-MQ-010: IPC failure on skip re-throws error without sending QUESTION_RESPONSE', async () => {
      const { useStreamingMachineWrapper, _resetSessionManagerForTesting } = await import(
        '@/hooks/useStreamingMachineWrapper'
      )
      _resetSessionManagerForTesting()

      const { result } = renderHook(() => useStreamingMachineWrapper())
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10))
      })

      // At question 1
      const mq = createMultiQuestion(1, { 'Pick a color?': 'Red' })
      await act(async () => {
        setMockSnapshot({
          ...mockSnapshotValue,
          context: { ...defaultContext(), activeQuestion: mq },
        })
        await new Promise((resolve) => setTimeout(resolve, 10))
      })

      // Make batch IPC fail
      mockRespondToQuestionBatchIpc.mockRejectedValueOnce(new Error('Network timeout'))

      // Skip — should throw the IPC error
      await expect(
        act(async () => {
          await result.current.respondToQuestion({
            requestId: 'req_mq_123',
            selectedValues: [],
            skipped: true,
          })
        }),
      ).rejects.toThrow('Network timeout')

      // sendQuestionResponse should NOT have been called
      expect(mockSendQuestionResponse).not.toHaveBeenCalled()
    })
  })

  describe('useCallback stability (Bug 2)', () => {
    it('USMW-MQ-008: respondToQuestion uses latest activeQuestion after advance', async () => {
      const { useStreamingMachineWrapper, _resetSessionManagerForTesting } = await import(
        '@/hooks/useStreamingMachineWrapper'
      )
      _resetSessionManagerForTesting()

      const { result } = renderHook(() => useStreamingMachineWrapper())
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10))
      })

      // Start at Q1
      const mq1 = createMultiQuestion(0, {})
      await act(async () => {
        setMockSnapshot({
          ...mockSnapshotValue,
          context: { ...defaultContext(), activeQuestion: mq1 },
        })
        await new Promise((resolve) => setTimeout(resolve, 10))
      })

      // Capture respondToQuestion reference at Q1
      const respondAtQ1 = result.current.respondToQuestion

      // Advance to Q2 (simulate XState state change)
      const mq2 = createMultiQuestion(1, { 'Pick a color?': 'Red' })
      await act(async () => {
        setMockSnapshot({
          ...mockSnapshotValue,
          context: { ...defaultContext(), activeQuestion: mq2 },
        })
        await new Promise((resolve) => setTimeout(resolve, 10))
      })

      // Use the CURRENT reference (result.current) — should use Q2 state
      await act(async () => {
        await result.current.respondToQuestion({
          requestId: 'req_mq_123',
          selectedValues: ['large'],
        })
      })

      // Should advance Q2 (Pick a size?), NOT Q1 (Pick a color?)
      expect(mockSendQuestionAdvance).toHaveBeenCalledWith(
        'req_mq_123',
        'Pick a size?',
        'Large',
      )

      // Verify it was NOT called with Q1's question text
      expect(mockSendQuestionAdvance).not.toHaveBeenCalledWith(
        'req_mq_123',
        'Pick a color?',
        expect.any(String),
      )
    })
  })
})
