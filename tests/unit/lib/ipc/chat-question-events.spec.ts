/**
 * Chat Question Event Handler Tests
 * Test IDs: QEV-001 to QEV-004
 *
 * TDD RED Phase: Tests for question event handling in chat.ts
 *
 * These tests verify:
 * - ChatEventHandlers includes onQuestionRequest handler
 * - deliverEventToHandler routes question/request events correctly
 * - subscribeToChatEvents subscribes to question/request event
 * - QuestionRequestEvent type has correct structure
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Total event listeners (42 total):
// 12 core (incl. tool/input-delta, IMPL-033) + 1 permission + 1 hook + 2 subagent
// + 3 task (started/progress/notification)
// + 1 rate-limited + 1 balance-warning + 1 question + 1 widget + 1 project + 1 title
// + 1 plugin-skills + 1 project-path-invalidated + 3 ccw (F-003 IMPL-006 retired
// ccw/cli-output; F-003b IMPL-004 / clarification #4: ccw/{flow,queue,loop}-update
// Tauri channels UNCHANGED — only the dispatcher routes to renamed
// onOrion*Update handler keys + JSON wire tags now orion{X}Update via serde
// alias) + 8 orion-cli (F-003 IMPL-004: agent-message/thought/tool-call/
// tool-result/progress/metadata/stdout/output) + 3 para-pipeline
// + 1 agent-bind (agent/bind-result, Stage D PLAN-agent-picker-selection-fix) = 43
const TOTAL_EVENT_LISTENERS = 43

describe('ChatEventHandlers - Question Events', () => {
  // Mock Tauri event API
  const mockListen = vi.fn()
  const mockUnlisten = vi.fn()

  beforeEach(async () => {
    vi.resetModules()

    // Mock @tauri-apps/api/event
    vi.doMock('@tauri-apps/api/event', () => ({
      listen: vi.fn().mockImplementation(async (eventName, handler) => {
        mockListen(eventName, handler)
        return mockUnlisten
      }),
    }))

    // Mock @tauri-apps/api/core
    vi.doMock('@tauri-apps/api/core', () => ({
      invoke: vi.fn().mockResolvedValue('mocked'),
    }))

    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
  })

  // ===========================================================================
  // QEV-001: ChatEventHandlers includes onQuestionRequest
  // ===========================================================================

  describe('QEV-001: ChatEventHandlers includes onQuestionRequest', () => {
    it('should accept onQuestionRequest handler in ChatEventHandlers', async () => {
      const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

      const questionHandler = vi.fn()

      // This should compile and work - handlers should accept onQuestionRequest
      // The test will fail if ChatEventHandlers doesn't include onQuestionRequest
      const handlers = {
        onMessageStart: vi.fn(),
        onQuestionRequest: questionHandler,
      }

      // Should not throw - onQuestionRequest is a valid handler
      await subscribeToChatEvents(handlers)

      expect(handlers.onQuestionRequest).toBeDefined()
    })

    it('should have QuestionRequestEvent type with correct structure', async () => {
      // Import the module - types are checked at compile time
      const chatModule = await import('@/lib/ipc/chat')

      // Create a mock event that matches expected structure
      const mockEvent = {
        requestId: 'req_123',
        conversationId: 'conv_456',
        questions: [
          {
            index: 0,
            question: 'How should I format this?',
            header: 'Formatting Options',
            options: [
              { value: 'markdown', label: 'Markdown', description: 'Use markdown syntax' },
              { value: 'plain', label: 'Plain Text' },
            ],
            multiSelect: false,
          },
        ],
      }

      // Verify the structure matches what we expect
      expect(mockEvent.requestId).toBe('req_123')
      expect(mockEvent.conversationId).toBe('conv_456')
      expect(mockEvent.questions).toHaveLength(1)
      expect(mockEvent.questions[0].options).toHaveLength(2)

      // Module should be loaded
      expect(chatModule).toBeDefined()
    })
  })

  // ===========================================================================
  // QEV-002: deliverEventToHandler routes question/request to onQuestionRequest
  // ===========================================================================

  describe('QEV-002: deliverEventToHandler routes question/request', () => {
    it('should call onQuestionRequest when receiving orion://question/request event', async () => {
      const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

      const questionHandler = vi.fn()
      const handlers = {
        onMessageStart: vi.fn(),
        onQuestionRequest: questionHandler,
      }

      await subscribeToChatEvents(handlers)

      // Find the listener registered for question/request
      const questionListener = mockListen.mock.calls.find(
        (call) => call[0] === 'orion://question/request'
      )

      expect(questionListener).toBeDefined()

      // Simulate receiving a question/request event
      const mockPayload = {
        requestId: 'req_test',
        conversationId: 'conv_test',
        questions: [
          {
            index: 0,
            question: 'Test question?',
            header: 'Test Header',
            options: [{ value: 'opt1', label: 'Option 1' }],
            multiSelect: false,
          },
        ],
      }

      // Call the registered listener with mock event
      const listenerFn = questionListener![1]
      listenerFn({ payload: mockPayload })

      // Wait for async routing
      await new Promise((resolve) => setTimeout(resolve, 10))

      // Handler should have been called with the payload
      expect(questionHandler).toHaveBeenCalledWith(mockPayload)
    })

    it('should not throw when onQuestionRequest handler is not provided', async () => {
      const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

      // Handlers without onQuestionRequest
      const handlers = {
        onMessageStart: vi.fn(),
        onMessageChunk: vi.fn(),
      }

      await subscribeToChatEvents(handlers)

      // Find the listener
      const questionListener = mockListen.mock.calls.find(
        (call) => call[0] === 'orion://question/request'
      )

      expect(questionListener).toBeDefined()

      // Simulate event - should not throw even without handler
      const listenerFn = questionListener![1]
      expect(() => {
        listenerFn({
          payload: {
            requestId: 'req_test',
            conversationId: 'conv_test',
            questions: [],
          },
        })
      }).not.toThrow()
    })
  })

  // ===========================================================================
  // QEV-003: subscribeToChatEvents subscribes to question/request event
  // ===========================================================================

  describe('QEV-003: subscribeToChatEvents subscribes to question/request', () => {
    it('should register listener for orion://question/request', async () => {
      const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

      const handlers = {
        onMessageStart: vi.fn(),
        onQuestionRequest: vi.fn(),
      }

      await subscribeToChatEvents(handlers)

      // Verify orion://question/request is in the registered events
      const registeredEvents = mockListen.mock.calls.map((call) => call[0])
      expect(registeredEvents).toContain('orion://question/request')
    })

    it('should register correct total number of event listeners (17)', async () => {
      const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

      const handlers = {
        onMessageStart: vi.fn(),
      }

      await subscribeToChatEvents(handlers)

      // Should be 30 total listeners (see TOTAL_EVENT_LISTENERS)
      expect(mockListen).toHaveBeenCalledTimes(TOTAL_EVENT_LISTENERS)
    })

    it('should include question/request in events array alongside other events', async () => {
      const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

      const handlers = {
        onMessageStart: vi.fn(),
      }

      await subscribeToChatEvents(handlers)

      // Get all registered event names
      const eventNames = mockListen.mock.calls.map((call) => call[0])

      // Core events should still be registered
      expect(eventNames).toContain('orion://message/start')
      expect(eventNames).toContain('orion://message/chunk')
      expect(eventNames).toContain('orion://tool/start')
      expect(eventNames).toContain('orion://tool/complete')
      expect(eventNames).toContain('orion://session/complete')
      expect(eventNames).toContain('orion://session/error')

      // Permission events (only request remains after simplification)
      expect(eventNames).toContain('orion://permission/request')

      // Hook event
      expect(eventNames).toContain('orion://hook/event')

      // Subagent events
      expect(eventNames).toContain('orion://subagent/start')
      expect(eventNames).toContain('orion://subagent/complete')

      // Question event
      expect(eventNames).toContain('orion://question/request')
    })
  })

  // ===========================================================================
  // QEV-004: QuestionRequestEvent type structure validation
  // ===========================================================================

  describe('QEV-004: QuestionRequestEvent type structure', () => {
    it('should export QuestionRequestEvent type from chat module', async () => {
      // This test verifies the type is exported
      // It will fail at compile time if type doesn't exist
      const chatModule = await import('@/lib/ipc/chat')

      // Check that QuestionRequestEvent can be used in type context
      // The actual type checking happens at TypeScript compile time
      const isModuleLoaded = chatModule !== undefined
      expect(isModuleLoaded).toBe(true)

      // If we can create handlers with the right shape, the type exists
      const handlers: Parameters<typeof chatModule.subscribeToChatEvents>[0] = {
        onQuestionRequest: (event) => {
          // This callback should receive QuestionRequestEvent
          // Access properties to verify structure at compile time
          const _requestId = event.requestId
          const _conversationId = event.conversationId
          const _questions = event.questions
        },
      }

      expect(handlers.onQuestionRequest).toBeDefined()
    })

    it('should have questions array with proper option structure', async () => {
      const { subscribeToChatEvents } = await import('@/lib/ipc/chat')

      let receivedEvent: unknown = null
      const handlers = {
        onQuestionRequest: (event: unknown) => {
          receivedEvent = event
        },
      }

      await subscribeToChatEvents(handlers)

      // Find and trigger the listener
      const questionListener = mockListen.mock.calls.find(
        (call) => call[0] === 'orion://question/request'
      )

      const mockEvent = {
        requestId: 'req_struct',
        conversationId: 'conv_struct',
        questions: [
          {
            index: 0,
            question: 'First question?',
            header: 'Section A',
            options: [
              { value: 'a1', label: 'Choice A1', description: 'Description for A1' },
              { value: 'a2', label: 'Choice A2' },
            ],
            multiSelect: false,
          },
          {
            index: 1,
            question: 'Second question (multi)?',
            header: 'Section B',
            options: [
              { value: 'b1', label: 'Choice B1' },
              { value: 'b2', label: 'Choice B2' },
              { value: 'b3', label: 'Choice B3' },
            ],
            multiSelect: true,
          },
        ],
      }

      questionListener![1]({ payload: mockEvent })
      await new Promise((resolve) => setTimeout(resolve, 10))

      // Validate the received event structure
      expect(receivedEvent).toEqual(mockEvent)

      // TypeScript-level validation of structure
      const typed = receivedEvent as {
        requestId: string
        conversationId: string
        questions: Array<{
          index: number
          question: string
          header: string
          options: Array<{
            value: string
            label: string
            description?: string
          }>
          multiSelect: boolean
        }>
      }

      expect(typed.questions).toHaveLength(2)
      expect(typed.questions[0].multiSelect).toBe(false)
      expect(typed.questions[1].multiSelect).toBe(true)
      expect(typed.questions[0].options[0].description).toBe('Description for A1')
      expect(typed.questions[0].options[1].description).toBeUndefined()
    })
  })
})
