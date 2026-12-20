/**
 * Question IPC Batch Tests
 * Test IDs: QIPC-BATCH-001 to QIPC-BATCH-004
 *
 * TDD RED Phase: Tests for respondToQuestionBatch which sends
 * ALL multi-question answers in a single IPC call.
 *
 * The batch function sends the same `respond_to_question` Rust command
 * but with a complete answers map (all question→answer pairs).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { respondToQuestionBatch } from '@/lib/ipc/question'

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}))

describe('respondToQuestionBatch IPC', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('QIPC-BATCH-001: sends all answers in single invoke call', async () => {
    const { invoke } = await import('@tauri-apps/api/core')

    await respondToQuestionBatch('conv_1', 'req_1', {
      'Question 1?': 'Answer 1',
      'Question 2?': 'Answer 2',
      'Question 3?': 'Answer 3',
    })

    expect(invoke).toHaveBeenCalledTimes(1)
    expect(invoke).toHaveBeenCalledWith('respond_to_question', {
      conversationId: 'conv_1',
      requestId: 'req_1',
      answers: {
        'Question 1?': 'Answer 1',
        'Question 2?': 'Answer 2',
        'Question 3?': 'Answer 3',
      },
    })
  })

  it('QIPC-BATCH-002: handles single-question batch (backward compat)', async () => {
    const { invoke } = await import('@tauri-apps/api/core')

    await respondToQuestionBatch('conv_1', 'req_1', {
      'Only one?': 'Yes',
    })

    expect(invoke).toHaveBeenCalledWith('respond_to_question', {
      conversationId: 'conv_1',
      requestId: 'req_1',
      answers: {
        'Only one?': 'Yes',
      },
    })
  })

  it('QIPC-BATCH-003: handles empty string answers for skipped questions', async () => {
    const { invoke } = await import('@tauri-apps/api/core')

    await respondToQuestionBatch('conv_1', 'req_1', {
      'Question 1?': 'Answered',
      'Question 2?': '',
      'Question 3?': '',
    })

    expect(invoke).toHaveBeenCalledWith('respond_to_question', {
      conversationId: 'conv_1',
      requestId: 'req_1',
      answers: {
        'Question 1?': 'Answered',
        'Question 2?': '',
        'Question 3?': '',
      },
    })
  })

  it('QIPC-BATCH-004: propagates invoke errors', async () => {
    const { invoke } = await import('@tauri-apps/api/core')
    vi.mocked(invoke).mockRejectedValue(new Error('IPC failed'))

    await expect(
      respondToQuestionBatch('conv_err', 'req_err', { 'Q?': 'A' }),
    ).rejects.toThrow('IPC failed')
  })
})
