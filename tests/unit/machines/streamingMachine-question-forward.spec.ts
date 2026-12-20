/**
 * StreamingMachine QUESTION_FORWARD Event Tests
 * Test IDs: QSM-FWD-001 to QSM-FWD-008
 *
 * TDD RED Phase: Tests for the forward navigation in multi-question flow.
 * QUESTION_FORWARD increments currentIndex without submitting or accumulating answers.
 * Mirrors the existing QUESTION_BACK event behavior in the opposite direction.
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

describe('StreamingMachine QUESTION_FORWARD', () => {
  // ===========================================================================
  // QSM-FWD-001: Event Type Validation
  // ===========================================================================

  describe('Event Type', () => {
    it('QSM-FWD-001: QUESTION_FORWARD is a valid event type', () => {
      const event: StreamingEvent = {
        type: 'QUESTION_FORWARD',
      }
      expect(event.type).toBe('QUESTION_FORWARD')
    })
  })

  // ===========================================================================
  // QSM-FWD-002 to QSM-FWD-005: Context Updates
  // ===========================================================================

  describe('Context Updates', () => {
    it('QSM-FWD-002: increments currentIndex by 1', () => {
      const actor = setupMultiQuestion(3)

      expect(actor.getSnapshot().context.activeQuestion?.currentIndex).toBe(0)

      // First go back is not possible from index 0, so advance using QUESTION_ADVANCE to get to index 1
      actor.send({
        type: 'QUESTION_ADVANCE',
        requestId: 'req_multi',
        questionText: 'Question 1?',
        answerValue: 'Option A0',
      })
      expect(actor.getSnapshot().context.activeQuestion?.currentIndex).toBe(1)

      // Go back to index 0
      actor.send({ type: 'QUESTION_BACK' })
      expect(actor.getSnapshot().context.activeQuestion?.currentIndex).toBe(0)

      // Now go forward to index 1
      actor.send({ type: 'QUESTION_FORWARD' })
      expect(actor.getSnapshot().context.activeQuestion?.currentIndex).toBe(1)
    })

    it('QSM-FWD-003: does not exceed question count (upper bound)', () => {
      const actor = setupMultiQuestion(3)

      // Advance to index 2 (last question)
      actor.send({
        type: 'QUESTION_ADVANCE',
        requestId: 'req_multi',
        questionText: 'Question 1?',
        answerValue: 'A',
      })
      actor.send({
        type: 'QUESTION_ADVANCE',
        requestId: 'req_multi',
        questionText: 'Question 2?',
        answerValue: 'B',
      })
      expect(actor.getSnapshot().context.activeQuestion?.currentIndex).toBe(2)

      // QUESTION_FORWARD at index 2 (last of 3) should stay at 2
      actor.send({ type: 'QUESTION_FORWARD' })
      expect(actor.getSnapshot().context.activeQuestion?.currentIndex).toBe(2)
    })

    it('QSM-FWD-004: does not modify answers when navigating forward', () => {
      const actor = setupMultiQuestion(3)

      // Advance to index 1 with an answer
      actor.send({
        type: 'QUESTION_ADVANCE',
        requestId: 'req_multi',
        questionText: 'Question 1?',
        answerValue: 'My Answer',
      })
      const answersBefore = { ...actor.getSnapshot().context.activeQuestion?.answers }

      // Go back then forward
      actor.send({ type: 'QUESTION_BACK' })
      actor.send({ type: 'QUESTION_FORWARD' })

      const answersAfter = actor.getSnapshot().context.activeQuestion?.answers
      expect(answersAfter).toEqual(answersBefore)
    })

    it('QSM-FWD-005: no-op when activeQuestion is null', () => {
      const actor = createActor(streamingMachine, { input: {} })
      actor.start()

      // No question active, sending QUESTION_FORWARD should not crash
      actor.send({ type: 'QUESTION_FORWARD' })
      expect(actor.getSnapshot().context.activeQuestion).toBeNull()
    })
  })

  // ===========================================================================
  // QSM-FWD-006 to QSM-FWD-008: Edge Cases
  // ===========================================================================

  describe('Edge Cases', () => {
    it('QSM-FWD-006: single-question flow stays at index 0', () => {
      const actor = setupMultiQuestion(1)

      expect(actor.getSnapshot().context.activeQuestion?.currentIndex).toBe(0)

      actor.send({ type: 'QUESTION_FORWARD' })
      expect(actor.getSnapshot().context.activeQuestion?.currentIndex).toBe(0)
    })

    it('QSM-FWD-007: preserves requestId and other fields', () => {
      const actor = setupMultiQuestion(3)

      actor.send({
        type: 'QUESTION_ADVANCE',
        requestId: 'req_multi',
        questionText: 'Question 1?',
        answerValue: 'A',
      })
      actor.send({ type: 'QUESTION_BACK' })

      const before = actor.getSnapshot().context.activeQuestion
      actor.send({ type: 'QUESTION_FORWARD' })
      const after = actor.getSnapshot().context.activeQuestion

      expect(after?.requestId).toBe(before?.requestId)
      expect(after?.questions).toBe(before?.questions)
      expect(after?.status).toBe(before?.status)
    })

    it('QSM-FWD-008: back then forward returns to same index', () => {
      const actor = setupMultiQuestion(3)

      // Advance to index 1
      actor.send({
        type: 'QUESTION_ADVANCE',
        requestId: 'req_multi',
        questionText: 'Question 1?',
        answerValue: 'A',
      })
      expect(actor.getSnapshot().context.activeQuestion?.currentIndex).toBe(1)

      // Back to 0
      actor.send({ type: 'QUESTION_BACK' })
      expect(actor.getSnapshot().context.activeQuestion?.currentIndex).toBe(0)

      // Forward to 1
      actor.send({ type: 'QUESTION_FORWARD' })
      expect(actor.getSnapshot().context.activeQuestion?.currentIndex).toBe(1)
    })
  })
})
