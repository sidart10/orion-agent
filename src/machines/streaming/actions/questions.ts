/**
 * Question Actions
 * Extracted from streamingMachine.ts (TD-007)
 *
 * Actions for AskUserQuestion feature (question request/response).
 */

import { typedAssign as assign } from '../typed-assign'
import type { ActivityItem } from '@/components/chat/activity-types'

// =============================================================================
// Question Actions (AskUserQuestion Feature)
// =============================================================================

/**
 * Handle incoming question request from SDK
 * (AskUserQuestion Feature)
 */
export const handleQuestionRequest = assign({
  activeQuestion: ({ event }) => {
    if (event.type !== 'QUESTION_REQUEST') return null
    return {
      requestId: event.requestId,
      conversationId: event.conversationId,
      questions: event.questions,
      currentIndex: 0,
      answers: {},
      status: 'pending' as const,
    }
  },
  // Add question item to activity stream
  activityStream: ({ context, event }) => {
    if (event.type !== 'QUESTION_REQUEST') return context.activityStream
    const questionItem: ActivityItem = {
      id: `question_${event.requestId}`,
      type: 'question',
      timestamp: Date.now(),
      requestId: event.requestId,
      questions: event.questions,
      currentIndex: 0,
      answers: {},
      status: 'pending',
    } as ActivityItem
    return [...context.activityStream, questionItem]
  },
})

/**
 * Handle question advance (user answered a non-last question in multi-question flow)
 * Increments currentIndex and accumulates the answer without completing.
 * (AskUserQuestion Feature - Multi-Question Flow)
 */
export const handleQuestionAdvance = assign({
  activeQuestion: ({ context, event }) => {
    if (event.type !== 'QUESTION_ADVANCE' || !context.activeQuestion) return context.activeQuestion
    // Guard: only advance if requestId matches to prevent desync with activity stream
    if (event.requestId !== context.activeQuestion.requestId) return context.activeQuestion
    return {
      ...context.activeQuestion,
      currentIndex: context.activeQuestion.currentIndex + 1,
      answers: {
        ...context.activeQuestion.answers,
        [event.questionText]: event.answerValue,
      },
    }
  },
  activityStream: ({ context, event }) => {
    if (event.type !== 'QUESTION_ADVANCE') return context.activityStream
    return context.activityStream.map((item) => {
      if (item.type === 'question' && 'requestId' in item && item.requestId === event.requestId) {
        const currentIndex = 'currentIndex' in item ? (item.currentIndex as number) + 1 : 1
        const currentAnswers = 'answers' in item ? (item.answers as Record<string, string>) : {}
        return {
          ...item,
          currentIndex,
          answers: { ...currentAnswers, [event.questionText]: event.answerValue },
        } as ActivityItem
      }
      return item
    })
  },
})

/**
 * Handle question back navigation (go to previous question in multi-question flow)
 * Pure frontend — no sidecar/Rust changes needed.
 * (A2UI: Multi-Question Navigation)
 */
export const handleQuestionBack = assign({
  activeQuestion: ({ context }) => {
    if (!context.activeQuestion || context.activeQuestion.currentIndex <= 0) return context.activeQuestion
    return {
      ...context.activeQuestion,
      currentIndex: context.activeQuestion.currentIndex - 1,
    }
  },
})

/**
 * Handle question forward navigation (go to next question in multi-question flow)
 * Pure frontend -- no sidecar/Rust changes needed.
 * Mirrors handleQuestionBack in the opposite direction.
 * (A2UI: Multi-Question Navigation)
 */
export const handleQuestionForward = assign({
  activeQuestion: ({ context }) => {
    if (!context.activeQuestion) return context.activeQuestion
    const nextIndex = context.activeQuestion.currentIndex + 1
    if (nextIndex >= context.activeQuestion.questions.length) return context.activeQuestion
    return {
      ...context.activeQuestion,
      currentIndex: nextIndex,
    }
  },
})

/**
 * Handle question response (user answered or skipped)
 * (AskUserQuestion Feature)
 */
export const handleQuestionResponse = assign({
  // Keep activeQuestion but update its status (don't clear - component needs to show completed state)
  activeQuestion: ({ context, event }) => {
    if (event.type !== 'QUESTION_RESPONSE' || !context.activeQuestion) return null
    return {
      ...context.activeQuestion,
      status: event.skipped ? 'skipped' as const : 'completed' as const,
      answers: event.answers,
    }
  },
  // Update question item status in activity stream
  activityStream: ({ context, event }) => {
    if (event.type !== 'QUESTION_RESPONSE') return context.activityStream
    return context.activityStream.map((item) => {
      if (item.type === 'question' && 'requestId' in item && item.requestId === event.requestId) {
        return {
          ...item,
          status: event.skipped ? 'skipped' : 'completed',
          answers: event.answers,
        } as ActivityItem
      }
      return item
    })
  },
})
