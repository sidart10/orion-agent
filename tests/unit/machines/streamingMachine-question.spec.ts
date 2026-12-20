/**
 * StreamingMachine Question Event Tests
 * Test IDs: QSM-001 to QSM-020
 *
 * TDD RED Phase: Tests for question handling in the streaming machine.
 * These tests verify the XState machine properly handles AskUserQuestion events.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createActor } from 'xstate'
import { streamingMachine, type StreamingEvent, type StreamingContext } from '@/machines/streamingMachine'

describe('StreamingMachine Question Events', () => {
  // ===========================================================================
  // QSM-001 to QSM-004: Event Types
  // ===========================================================================

  describe('Event Types', () => {
    it('QSM-001: QUESTION_REQUEST event type is valid', () => {
      const event: StreamingEvent = {
        type: 'QUESTION_REQUEST',
        requestId: 'req_123',
        conversationId: 'conv_456',
        questions: [
          {
            index: 0,
            question: 'What is this?',
            header: 'Context',
            options: [{ value: 'opt1', label: 'Option 1', description: 'Desc' }],
            multiSelect: false,
          },
        ],
      }
      expect(event.type).toBe('QUESTION_REQUEST')
    })

    it('QSM-002: QUESTION_REQUEST has required fields', () => {
      const event: StreamingEvent = {
        type: 'QUESTION_REQUEST',
        requestId: 'req_123',
        conversationId: 'conv_456',
        questions: [],
      }
      expect(event.requestId).toBeDefined()
      expect(event.conversationId).toBeDefined()
      expect(event.questions).toBeDefined()
    })

    it('QSM-003: QUESTION_RESPONSE event type is valid', () => {
      const event: StreamingEvent = {
        type: 'QUESTION_RESPONSE',
        requestId: 'req_123',
        answers: { 'What is this?': 'Option 1' },
      }
      expect(event.type).toBe('QUESTION_RESPONSE')
    })

    it('QSM-004: QUESTION_RESPONSE has required fields', () => {
      const event: StreamingEvent = {
        type: 'QUESTION_RESPONSE',
        requestId: 'req_123',
        answers: {},
      }
      expect(event.requestId).toBeDefined()
      expect(event.answers).toBeDefined()
    })
  })

  // ===========================================================================
  // QSM-005 to QSM-008: Context Tests
  // ===========================================================================

  describe('Context', () => {
    it('QSM-005: initial context has activeQuestion null', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      expect(actor.getSnapshot().context.activeQuestion).toBeNull()
      actor.stop()
    })

    it('QSM-006: QUESTION_REQUEST stores question in context', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({
        type: 'QUESTION_REQUEST',
        requestId: 'req_123',
        conversationId: 'conv_456',
        questions: [{ index: 0, question: 'Test?', header: 'H', options: [], multiSelect: false }],
      })

      const ctx = actor.getSnapshot().context
      expect(ctx.activeQuestion).not.toBeNull()
      expect(ctx.activeQuestion?.requestId).toBe('req_123')
      actor.stop()
    })

    it('QSM-007: QUESTION_RESPONSE updates activeQuestion status to completed', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      // First send request
      actor.send({
        type: 'QUESTION_REQUEST',
        requestId: 'req_123',
        conversationId: 'conv_456',
        questions: [{ index: 0, question: 'Test?', header: 'H', options: [], multiSelect: false }],
      })

      // Then send response
      actor.send({
        type: 'QUESTION_RESPONSE',
        requestId: 'req_123',
        answers: { 'Test?': 'Answer' },
      })

      // activeQuestion should persist with 'completed' status (cleared on next SEND)
      const aq = actor.getSnapshot().context.activeQuestion
      expect(aq).not.toBeNull()
      expect(aq?.status).toBe('completed')
      expect(aq?.answers).toEqual({ 'Test?': 'Answer' })
      actor.stop()
    })

    it('QSM-008: QUESTION_RESPONSE with skipped updates status to skipped', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({
        type: 'QUESTION_REQUEST',
        requestId: 'req_123',
        conversationId: 'conv_456',
        questions: [{ index: 0, question: 'Test?', header: 'H', options: [], multiSelect: false }],
      })

      actor.send({
        type: 'QUESTION_RESPONSE',
        requestId: 'req_123',
        answers: {}, // Empty = skipped
        skipped: true,
      })

      // activeQuestion should persist with 'skipped' status (cleared on next SEND)
      const aq = actor.getSnapshot().context.activeQuestion
      expect(aq).not.toBeNull()
      expect(aq?.status).toBe('skipped')
      actor.stop()
    })

    it('QSM-008b: SEND clears completed activeQuestion', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      // Setup: question answered
      actor.send({
        type: 'QUESTION_REQUEST',
        requestId: 'req_123',
        conversationId: 'conv_456',
        questions: [{ index: 0, question: 'Test?', header: 'H', options: [], multiSelect: false }],
      })
      actor.send({
        type: 'QUESTION_RESPONSE',
        requestId: 'req_123',
        answers: { 'Test?': 'Answer' },
      })

      // Verify question persists with completed status
      expect(actor.getSnapshot().context.activeQuestion?.status).toBe('completed')

      // User sends new message
      actor.send({ type: 'SEND', prompt: 'Hello' })

      // Now activeQuestion should be cleared
      expect(actor.getSnapshot().context.activeQuestion).toBeNull()
      actor.stop()
    })
  })

  // ===========================================================================
  // QSM-009 to QSM-012: State Transitions
  // ===========================================================================

  describe('State Transitions', () => {
    it('QSM-009: QUESTION_REQUEST accepted during streaming', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      // Simulate streaming state
      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      actor.send({ type: 'CHUNK', text: 'Response text' })

      // Send question during streaming
      actor.send({
        type: 'QUESTION_REQUEST',
        requestId: 'q_123',
        conversationId: 'conv_456',
        questions: [{ index: 0, question: 'Clarify?', header: 'H', options: [], multiSelect: false }],
      })

      // Should have question in context
      expect(actor.getSnapshot().context.activeQuestion).not.toBeNull()
      actor.stop()
    })

    it('QSM-010: question does not change streaming state', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({ type: 'SEND', prompt: 'Hello' })
      actor.send({ type: 'STREAM_START', requestId: 'req_1', messageId: 'msg_1' })
      const stateBefore = actor.getSnapshot().value

      actor.send({
        type: 'QUESTION_REQUEST',
        requestId: 'q_123',
        conversationId: 'conv_456',
        questions: [],
      })

      const stateAfter = actor.getSnapshot().value
      expect(stateAfter).toEqual(stateBefore)
      actor.stop()
    })

    it('QSM-011: QUESTION_REQUEST adds item to activityStream', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({
        type: 'QUESTION_REQUEST',
        requestId: 'q_123',
        conversationId: 'conv_456',
        questions: [{ index: 0, question: 'Test?', header: 'H', options: [], multiSelect: false }],
      })

      const stream = actor.getSnapshot().context.activityStream
      const questionItem = stream.find(item => item.type === 'question')
      expect(questionItem).toBeDefined()
      actor.stop()
    })

    it('QSM-012: multiple questions queue in order', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({
        type: 'QUESTION_REQUEST',
        requestId: 'q_1',
        conversationId: 'conv_456',
        questions: [
          { index: 0, question: 'First?', header: 'H1', options: [], multiSelect: false },
          { index: 1, question: 'Second?', header: 'H2', options: [], multiSelect: false },
        ],
      })

      const ctx = actor.getSnapshot().context
      expect(ctx.activeQuestion?.questions).toHaveLength(2)
      expect(ctx.activeQuestion?.questions[0].question).toBe('First?')
      expect(ctx.activeQuestion?.questions[1].question).toBe('Second?')
      actor.stop()
    })
  })

  // ===========================================================================
  // QSM-013 to QSM-020: Activity Stream Item Tests
  // ===========================================================================

  describe('Activity Stream Items', () => {
    it('QSM-013: question activity item has correct type', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({
        type: 'QUESTION_REQUEST',
        requestId: 'q_123',
        conversationId: 'conv_456',
        questions: [{ index: 0, question: 'Test?', header: 'H', options: [], multiSelect: false }],
      })

      const questionItem = actor.getSnapshot().context.activityStream.find(i => i.type === 'question')
      expect(questionItem?.type).toBe('question')
      actor.stop()
    })

    it('QSM-014: question activity item has requestId', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({
        type: 'QUESTION_REQUEST',
        requestId: 'q_unique_123',
        conversationId: 'conv_456',
        questions: [],
      })

      const questionItem = actor.getSnapshot().context.activityStream.find(i => i.type === 'question') as any
      expect(questionItem?.requestId).toBe('q_unique_123')
      actor.stop()
    })

    it('QSM-015: question activity item starts as pending', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({
        type: 'QUESTION_REQUEST',
        requestId: 'q_123',
        conversationId: 'conv_456',
        questions: [],
      })

      const questionItem = actor.getSnapshot().context.activityStream.find(i => i.type === 'question') as any
      expect(questionItem?.status).toBe('pending')
      actor.stop()
    })

    it('QSM-016: response updates question item to completed', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({
        type: 'QUESTION_REQUEST',
        requestId: 'q_123',
        conversationId: 'conv_456',
        questions: [],
      })

      actor.send({
        type: 'QUESTION_RESPONSE',
        requestId: 'q_123',
        answers: { 'Test?': 'Answer' },
      })

      const questionItem = actor.getSnapshot().context.activityStream.find(i =>
        i.type === 'question' && (i as any).requestId === 'q_123'
      ) as any
      expect(questionItem?.status).toBe('completed')
      actor.stop()
    })

    it('QSM-018: machine ignores unknown event type', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      const stateBefore = actor.getSnapshot().value

      // @ts-expect-error - testing runtime behavior with invalid event
      actor.send({ type: 'INVALID_EVENT_TYPE' })

      const stateAfter = actor.getSnapshot().value
      expect(stateAfter).toEqual(stateBefore) // State unchanged
      actor.stop()
    })

    it('QSM-019: sending to stopped actor does not crash', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()
      actor.stop()

      // This should not throw
      expect(() => {
        actor.send({
          type: 'QUESTION_REQUEST',
          requestId: 'req_123',
          conversationId: 'conv_456',
          questions: [],
        })
      }).not.toThrow()
    })

    it('QSM-020: multiple questions track currentIndex for sequential flow', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({
        type: 'QUESTION_REQUEST',
        requestId: 'req_multi',
        conversationId: 'conv_456',
        questions: [
          { index: 0, question: 'First?', header: 'H1', options: [], multiSelect: false },
          { index: 1, question: 'Second?', header: 'H2', options: [], multiSelect: false },
          { index: 2, question: 'Third?', header: 'H3', options: [], multiSelect: false },
        ],
      })

      const ctx = actor.getSnapshot().context
      expect(ctx.activeQuestion).not.toBeNull()
      expect(ctx.activeQuestion?.currentIndex).toBe(0) // Start at first question
      expect(ctx.activeQuestion?.answers).toEqual({}) // No answers yet

      actor.stop()
    })
  })
})
