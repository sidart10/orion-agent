/**
 * Question IPC Module Tests
 * Test IDs: QIPC-001 to QIPC-006
 *
 * Tests for the IPC wrapper that converts frontend question responses
 * to SDK format and sends them to the backend.
 *
 * SDK Format Expected:
 * {
 *   behavior: "allow",
 *   updatedInput: {
 *     questions: [...],
 *     answers: {
 *       "Question text?": "Label" // Single: label
 *       "Multi question?": "Label1, Label2" // Multi: comma-joined labels
 *     }
 *   }
 * }
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { respondToQuestion } from '@/lib/ipc/question'
import type { QuestionOption } from '@/components/chat/activity-types'

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}))

describe('respondToQuestion IPC - SDK Format Conversion', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('QIPC-001: calls tauri invoke with SDK format', async () => {
    const { invoke } = await import('@tauri-apps/api/core')

    const options: QuestionOption[] = [
      { value: 'opt1', label: 'Option A' },
      { value: 'opt2', label: 'Option B' },
    ]

    await respondToQuestion(
      'conv_123',      // conversationId
      'req_123',       // requestId
      'How should I format?', // questionText
      options,         // options
      ['opt1']         // selectedValues
    )

    expect(invoke).toHaveBeenCalledWith('respond_to_question', {
      conversationId: 'conv_123',
      requestId: 'req_123',
      answers: {
        'How should I format?': 'Option A',
      },
    })
  })

  it('QIPC-002: handles multi-select with comma-joined labels', async () => {
    const { invoke } = await import('@tauri-apps/api/core')

    const options: QuestionOption[] = [
      { value: 'intro', label: 'Introduction' },
      { value: 'body', label: 'Body' },
      { value: 'concl', label: 'Conclusion' },
    ]

    await respondToQuestion(
      'conv_123',
      'req_456',
      'Which sections?',
      options,
      ['intro', 'concl'],  // selectedValues
      undefined,           // customValue
      true                 // multiSelect
    )

    expect(invoke).toHaveBeenCalledWith('respond_to_question', {
      conversationId: 'conv_123',
      requestId: 'req_456',
      answers: {
        'Which sections?': 'Introduction, Conclusion',
      },
    })
  })

  it('QIPC-003: uses customValue directly when provided', async () => {
    const { invoke } = await import('@tauri-apps/api/core')

    const options: QuestionOption[] = [
      { value: 'opt1', label: 'Standard' },
    ]

    await respondToQuestion(
      'conv_789',
      'req_789',
      'Other preference?',
      options,
      [],                    // no selectedValues
      'My custom answer'     // customValue
    )

    expect(invoke).toHaveBeenCalledWith('respond_to_question', {
      conversationId: 'conv_789',
      requestId: 'req_789',
      answers: {
        'Other preference?': 'My custom answer',
      },
    })
  })

  it('QIPC-004: maps value to label correctly', async () => {
    const { invoke } = await import('@tauri-apps/api/core')

    const options: QuestionOption[] = [
      { value: 'v1', label: 'Label One', description: 'First option' },
      { value: 'v2', label: 'Label Two', description: 'Second option' },
    ]

    await respondToQuestion(
      'conv_001',
      'req_001',
      'Choose your preference:',
      options,
      ['v1']  // selectedValues uses value, not label
    )

    // The answer should use the label 'Label One', not the value 'v1'
    expect(invoke).toHaveBeenCalledWith('respond_to_question', {
      conversationId: 'conv_001',
      requestId: 'req_001',
      answers: {
        'Choose your preference:': 'Label One',
      },
    })
  })

  it('QIPC-005: handles empty selectedValues', async () => {
    const { invoke } = await import('@tauri-apps/api/core')

    const options: QuestionOption[] = [
      { value: 'opt1', label: 'Only Option' },
    ]

    await respondToQuestion(
      'conv_empty',
      'req_empty',
      'Any choice?',
      options,
      []  // empty selectedValues
    )

    expect(invoke).toHaveBeenCalledWith('respond_to_question', {
      conversationId: 'conv_empty',
      requestId: 'req_empty',
      answers: {
        'Any choice?': '',
      },
    })
  })

  it('QIPC-006: handles invoke error', async () => {
    const { invoke } = await import('@tauri-apps/api/core')
    vi.mocked(invoke).mockRejectedValue(new Error('IPC failed'))

    const options: QuestionOption[] = [
      { value: 'opt1', label: 'Option' },
    ]

    await expect(
      respondToQuestion(
        'conv_err',
        'req_err',
        'Will this fail?',
        options,
        ['opt1']
      )
    ).rejects.toThrow('IPC failed')
  })
})
