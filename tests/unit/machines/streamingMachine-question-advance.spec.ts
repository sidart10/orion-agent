/**
 * StreamingMachine QUESTION_ADVANCE Event Tests
 * Test IDs: QSM-ADV-001 to QSM-ADV-012
 *
 * TDD RED Phase: Tests for the multi-question advancement flow.
 * QUESTION_ADVANCE increments currentIndex and accumulates answers
 * without triggering IPC or completing the question.
 */

import { describe, it, expect } from 'vitest'
import { createActor } from 'xstate'
import { streamingMachine, type StreamingEvent } from '@/machines/streamingMachine'

// Helper: send a multi-question request and return the actor
function setupMultiQuestion(questionCount = 3) {
  const actor = createActor(streamingMachine, { input: {} })
  actor.start()

  const questions = Array.from({ length: questionCount }, (_, i) => ({
    index: i,
    question: `Question ${i + 1}?`,
    header: `H${i + 1}`,
    options: [
      { value: `q${i}_opt1`, label: `Option A${i}` },
      { value: `q${i}_opt2`, label: `Option B${i}` },
    ],
    multiSelect: false,
  }))

  actor.send({
    type: 'QUESTION_REQUEST',
    requestId: 'req_multi',
    conversationId: 'conv_1',
    questions,
  })

  return actor
}

describe('StreamingMachine QUESTION_ADVANCE', () => {
  // ===========================================================================
  // QSM-ADV-001 to QSM-ADV-003: Event Type Validation
  // ===========================================================================

  describe('Event Type', () => {
    it('QSM-ADV-001: QUESTION_ADVANCE is a valid event type', () => {
      // This test verifies the type system accepts QUESTION_ADVANCE
      const event: StreamingEvent = {
        type: 'QUESTION_ADVANCE',
        requestId: 'req_123',
        questionText: 'Question 1?',
        answerValue: 'Option A',
      }
      expect(event.type).toBe('QUESTION_ADVANCE')
    })

    it('QSM-ADV-002: QUESTION_ADVANCE has required fields', () => {
      const event: StreamingEvent = {
        type: 'QUESTION_ADVANCE',
        requestId: 'req_123',
        questionText: 'What color?',
        answerValue: 'Blue',
      }
      expect(event.requestId).toBeDefined()
      expect(event.questionText).toBeDefined()
      expect(event.answerValue).toBeDefined()
    })
  })

  // ===========================================================================
  // QSM-ADV-003 to QSM-ADV-007: Context Updates
  // ===========================================================================

  describe('Context Updates', () => {
    it('QSM-ADV-003: increments currentIndex by 1', () => {
      const actor = setupMultiQuestion(3)

      expect(actor.getSnapshot().context.activeQuestion?.currentIndex).toBe(0)

      actor.send({
        type: 'QUESTION_ADVANCE',
        requestId: 'req_multi',
        questionText: 'Question 1?',
        answerValue: 'Option A0',
      })

      expect(actor.getSnapshot().context.activeQuestion?.currentIndex).toBe(1)
      actor.stop()
    })

    it('QSM-ADV-004: accumulates answer into answers map', () => {
      const actor = setupMultiQuestion(3)

      actor.send({
        type: 'QUESTION_ADVANCE',
        requestId: 'req_multi',
        questionText: 'Question 1?',
        answerValue: 'Option A0',
      })

      const answers = actor.getSnapshot().context.activeQuestion?.answers
      expect(answers).toEqual({ 'Question 1?': 'Option A0' })
      actor.stop()
    })

    it('QSM-ADV-005: keeps status as pending after advance', () => {
      const actor = setupMultiQuestion(3)

      actor.send({
        type: 'QUESTION_ADVANCE',
        requestId: 'req_multi',
        questionText: 'Question 1?',
        answerValue: 'Option A0',
      })

      expect(actor.getSnapshot().context.activeQuestion?.status).toBe('pending')
      actor.stop()
    })

    it('QSM-ADV-006: accumulates multiple advances sequentially', () => {
      const actor = setupMultiQuestion(3)

      // Answer Q1
      actor.send({
        type: 'QUESTION_ADVANCE',
        requestId: 'req_multi',
        questionText: 'Question 1?',
        answerValue: 'Answer 1',
      })

      // Answer Q2
      actor.send({
        type: 'QUESTION_ADVANCE',
        requestId: 'req_multi',
        questionText: 'Question 2?',
        answerValue: 'Answer 2',
      })

      const ctx = actor.getSnapshot().context.activeQuestion
      expect(ctx?.currentIndex).toBe(2)
      expect(ctx?.answers).toEqual({
        'Question 1?': 'Answer 1',
        'Question 2?': 'Answer 2',
      })
      expect(ctx?.status).toBe('pending')
      actor.stop()
    })

    it('QSM-ADV-007: preserves other activeQuestion fields', () => {
      const actor = setupMultiQuestion(3)

      actor.send({
        type: 'QUESTION_ADVANCE',
        requestId: 'req_multi',
        questionText: 'Question 1?',
        answerValue: 'Answer 1',
      })

      const ctx = actor.getSnapshot().context.activeQuestion
      expect(ctx?.requestId).toBe('req_multi')
      expect(ctx?.conversationId).toBe('conv_1')
      expect(ctx?.questions).toHaveLength(3)
      actor.stop()
    })
  })

  // ===========================================================================
  // QSM-ADV-008 to QSM-ADV-010: Activity Stream Updates
  // ===========================================================================

  describe('Activity Stream', () => {
    it('QSM-ADV-008: updates activity stream item currentIndex', () => {
      const actor = setupMultiQuestion(3)

      actor.send({
        type: 'QUESTION_ADVANCE',
        requestId: 'req_multi',
        questionText: 'Question 1?',
        answerValue: 'Answer 1',
      })

      const questionItem = actor.getSnapshot().context.activityStream.find(
        (i) => i.type === 'question' && 'requestId' in i && i.requestId === 'req_multi',
      ) as any
      expect(questionItem?.currentIndex).toBe(1)
      actor.stop()
    })

    it('QSM-ADV-009: updates activity stream item answers', () => {
      const actor = setupMultiQuestion(3)

      actor.send({
        type: 'QUESTION_ADVANCE',
        requestId: 'req_multi',
        questionText: 'Question 1?',
        answerValue: 'Answer 1',
      })

      const questionItem = actor.getSnapshot().context.activityStream.find(
        (i) => i.type === 'question' && 'requestId' in i && i.requestId === 'req_multi',
      ) as any
      expect(questionItem?.answers).toEqual({ 'Question 1?': 'Answer 1' })
      actor.stop()
    })

    it('QSM-ADV-010: activity stream item stays pending during advance', () => {
      const actor = setupMultiQuestion(3)

      actor.send({
        type: 'QUESTION_ADVANCE',
        requestId: 'req_multi',
        questionText: 'Question 1?',
        answerValue: 'Answer 1',
      })

      const questionItem = actor.getSnapshot().context.activityStream.find(
        (i) => i.type === 'question' && 'requestId' in i && i.requestId === 'req_multi',
      ) as any
      expect(questionItem?.status).toBe('pending')
      actor.stop()
    })
  })

  // ===========================================================================
  // QSM-ADV-011 to QSM-ADV-012: Full Flow (Advance → Response)
  // ===========================================================================

  describe('Full Multi-Question Flow', () => {
    it('QSM-ADV-011: advance through all questions then complete', () => {
      const actor = setupMultiQuestion(3)

      // Advance through Q1 and Q2
      actor.send({
        type: 'QUESTION_ADVANCE',
        requestId: 'req_multi',
        questionText: 'Question 1?',
        answerValue: 'A1',
      })
      actor.send({
        type: 'QUESTION_ADVANCE',
        requestId: 'req_multi',
        questionText: 'Question 2?',
        answerValue: 'A2',
      })

      // Final question completes via QUESTION_RESPONSE
      actor.send({
        type: 'QUESTION_RESPONSE',
        requestId: 'req_multi',
        answers: { 'Question 1?': 'A1', 'Question 2?': 'A2', 'Question 3?': 'A3' },
      })

      const ctx = actor.getSnapshot().context.activeQuestion
      expect(ctx?.status).toBe('completed')
      expect(ctx?.answers).toEqual({
        'Question 1?': 'A1',
        'Question 2?': 'A2',
        'Question 3?': 'A3',
      })
      actor.stop()
    })

    it('QSM-ADV-012: single-question flow bypasses advance entirely', () => {
      // Single question: no QUESTION_ADVANCE needed, direct QUESTION_RESPONSE
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      actor.send({
        type: 'QUESTION_REQUEST',
        requestId: 'req_single',
        conversationId: 'conv_1',
        questions: [
          { index: 0, question: 'Only one?', header: 'H', options: [], multiSelect: false },
        ],
      })

      // Direct response (backward compatible)
      actor.send({
        type: 'QUESTION_RESPONSE',
        requestId: 'req_single',
        answers: { 'Only one?': 'Yes' },
      })

      const ctx = actor.getSnapshot().context.activeQuestion
      expect(ctx?.status).toBe('completed')
      expect(ctx?.answers).toEqual({ 'Only one?': 'Yes' })
      actor.stop()
    })
  })

  // ===========================================================================
  // QSM-ADV-013: Activity Stream Desync (Medium Issue 3)
  // ===========================================================================

  describe('Activity Stream Desync Safety', () => {
    it('QSM-ADV-013: QUESTION_ADVANCE with mismatched requestId leaves both stream and context unchanged', () => {
      const actor = setupMultiQuestion(3)

      // Verify initial stream has the question item
      const streamBefore = actor.getSnapshot().context.activityStream
      expect(streamBefore).toHaveLength(1)
      expect((streamBefore[0] as any).requestId).toBe('req_multi')

      // Send QUESTION_ADVANCE with WRONG requestId
      actor.send({
        type: 'QUESTION_ADVANCE',
        requestId: 'req_WRONG',
        questionText: 'Question 1?',
        answerValue: 'Answer 1',
      })

      // Stream item should be UNCHANGED
      const streamAfter = actor.getSnapshot().context.activityStream
      const item = streamAfter.find(
        (i) => i.type === 'question' && 'requestId' in i && i.requestId === 'req_multi',
      ) as any
      expect(item?.currentIndex).toBe(0)
      expect(item?.answers).toEqual({})

      // activeQuestion should ALSO be unchanged (requestId guard prevents desync)
      const ctx = actor.getSnapshot().context.activeQuestion
      expect(ctx?.currentIndex).toBe(0)
      expect(ctx?.answers).toEqual({})

      actor.stop()
    })

    it('QSM-ADV-014: QUESTION_ADVANCE with mismatched requestId should warn (after fix)', () => {
      // After fix: handleQuestionAdvance should only advance activeQuestion
      // when event.requestId matches activeQuestion.requestId
      const actor = setupMultiQuestion(3)

      actor.send({
        type: 'QUESTION_ADVANCE',
        requestId: 'req_WRONG',
        questionText: 'Question 1?',
        answerValue: 'Answer 1',
      })

      // After fix: activeQuestion should NOT advance for mismatched requestId
      const ctx = actor.getSnapshot().context.activeQuestion
      expect(ctx?.currentIndex).toBe(0)  // Should stay at 0, not advance to 1
      expect(ctx?.answers).toEqual({})   // Should not accumulate

      actor.stop()
    })
  })
})
