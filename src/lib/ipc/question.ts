/**
 * Question IPC Module
 *
 * IPC wrapper for responding to user questions.
 * Converts frontend question responses to SDK format.
 *
 * @see tests/unit/lib/ipc/question.spec.ts
 */

import { invoke } from '@tauri-apps/api/core'
import type { QuestionOption } from '@/components/chat/activity-types'

/**
 * Send a response to a user question via IPC.
 *
 * Converts frontend format (values) to SDK format (labels).
 * SDK expects: { answers: { "Question text?": "Label" } }
 *
 * @param conversationId - The conversation ID
 * @param requestId - The request ID for this question
 * @param questionText - The question text (used as key in answers)
 * @param options - Available options with value/label mappings
 * @param selectedValues - Array of selected option values
 * @param customValue - Optional custom text value (used directly if provided)
 * @param multiSelect - Whether multiple selections are allowed
 * @returns Promise that resolves when the response is sent
 */
export async function respondToQuestion(
  conversationId: string,
  requestId: string,
  questionText: string,
  options: QuestionOption[],
  selectedValues: string[],
  customValue?: string,
  _multiSelect?: boolean
): Promise<void> {
  // Determine the answer value
  let answerValue: string

  if (customValue !== undefined) {
    // Use custom value directly
    answerValue = customValue
  } else if (selectedValues.length === 0) {
    // Empty selection
    answerValue = ''
  } else {
    // Map values to labels
    const labels = selectedValues.map((value) => {
      const option = options.find((opt) => opt.value === value)
      return option?.label ?? value
    })
    answerValue = labels.join(', ')
  }

  await invoke('respond_to_question', {
    conversationId,
    requestId,
    answers: {
      [questionText]: answerValue,
    },
  })
}

/**
 * Send all question answers in a single batch IPC call.
 *
 * Used for multi-question flows where answers are accumulated locally
 * and sent once after the final question is answered (or on skip).
 * Same Rust command — no backend changes needed.
 */
export async function respondToQuestionBatch(
  conversationId: string,
  requestId: string,
  answers: Record<string, string>,
): Promise<void> {
  await invoke('respond_to_question', {
    conversationId,
    requestId,
    answers,
  })
}
