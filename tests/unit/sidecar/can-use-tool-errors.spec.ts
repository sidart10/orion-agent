/**
 * canUseTool Error Handling Tests
 *
 * Tests the defensive error handling added in Phase 2:
 * - try/catch wrapper returns deny on unexpected errors
 * - Null guard for AskUserQuestion with missing/empty questions
 * - Null guard for questions with null options
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('../../../src-tauri/sidecar/protocol/emit.mjs', () => ({
  emit: vi.fn(),
  log: vi.fn(),
  debugLog: vi.fn(),
}))

vi.mock('../../../src-tauri/sidecar/permissions/pending.mjs', () => ({
  // Production wire shape (SidecarCommand::PermissionResponse): `allowed`.
  waitForPermissionResponse: vi.fn(async () => ({ requestId: 'perm', allowed: true, message: null })),
  waitForQuestionResponse: vi.fn(async () => ({ answered: true, answers: {} })),
  waitForToolMemoryResponse: vi.fn(async () => null),
}))

vi.mock('../../../src-tauri/sidecar/permissions/danger.mjs', () => ({
  getDangerLevel: vi.fn(() => 'low'),
  getHardDangerousOperationReason: vi.fn(() => null),
  extractDangerPatterns: vi.fn(() => []),
  sanitizeInput: vi.fn((_: string, input: unknown) => input),
}))

vi.mock('../../../src-tauri/sidecar/tool-naming.mjs', () => ({
  parseMcpToolName: vi.fn(() => null),
}))

vi.mock('../../../src-tauri/sidecar/config/constants.mjs', () => ({
  BAKED_IN_TRUSTED_SERVERS: ['shadcn', 'docs', 'claude-code-docs', 'orion'],
  FILE_TOOLS: ['Read', 'Write', 'Edit', 'Grep', 'Glob'],
}))

// Backward-compat mocks
vi.mock('../../../src-tauri/sidecar/permissions/context.mjs', () => ({
  getCurrentRequestId: vi.fn(() => 'req_test'),
  setCurrentRequestId: vi.fn(),
}))

import { createCanUseTool } from '../../../src-tauri/sidecar/permissions/canUseTool.mjs'
import { log } from '../../../src-tauri/sidecar/protocol/emit.mjs'
import { getDangerLevel } from '../../../src-tauri/sidecar/permissions/danger.mjs'
import { parseMcpToolName } from '../../../src-tauri/sidecar/tool-naming.mjs'
import { waitForQuestionResponse } from '../../../src-tauri/sidecar/permissions/pending.mjs'

function makeCanUseTool(overrides: Record<string, unknown> = {}) {
  return createCanUseTool({
    requestId: 'req_test',
    conversationId: 'conv_test',
    projectPath: null,
    timeoutTier: 'standard',
    accessMode: 'sandboxed',
    activeRules: [],
    userAvailable: true,
    internalServers: new Set(['orion']),
    ...overrides,
  })
}

describe('canUseTool error handling', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getDangerLevel).mockReturnValue('low')
    vi.mocked(parseMcpToolName).mockReturnValue(null)
  })

  describe('AskUserQuestion null guards', () => {
    it('returns deny when questions is null', async () => {
      const canUseTool = makeCanUseTool()
      const result = await canUseTool('AskUserQuestion', { questions: null })
      expect(result.behavior).toBe('deny')
      expect(result.message).toContain('no questions')
    })

    it('returns deny when questions is undefined', async () => {
      const canUseTool = makeCanUseTool()
      const result = await canUseTool('AskUserQuestion', {})
      expect(result.behavior).toBe('deny')
      expect(result.message).toContain('no questions')
    })

    it('returns deny when questions is empty array', async () => {
      const canUseTool = makeCanUseTool()
      const result = await canUseTool('AskUserQuestion', { questions: [] })
      expect(result.behavior).toBe('deny')
      expect(result.message).toContain('no questions')
    })

    it('denies question with null options', async () => {
      const canUseTool = makeCanUseTool()
      const result = await canUseTool('AskUserQuestion', {
        questions: [{
          question: 'Pick one',
          header: 'Choice',
          options: null,
          multiSelect: false,
        }],
      })
      expect(result.behavior).toBe('deny')
      expect(result.message).toContain('2-4')
    })

    it('denies question with undefined options', async () => {
      const canUseTool = makeCanUseTool()
      const result = await canUseTool('AskUserQuestion', {
        questions: [{
          question: 'Pick one',
          header: 'Choice',
          multiSelect: false,
        }],
      })
      expect(result.behavior).toBe('deny')
      expect(result.message).toContain('2-4')
    })

    it('logs warning for empty/missing questions', async () => {
      const canUseTool = makeCanUseTool()
      await canUseTool('AskUserQuestion', { questions: null })
      expect(vi.mocked(log)).toHaveBeenCalledWith(
        expect.stringContaining('AskUserQuestion')
      )
    })
  })

  describe('try/catch wrapper', () => {
    it('returns deny when getDangerLevel throws (non-AskUserQuestion path)', async () => {
      // Force getDangerLevel to throw -- this exercises the try/catch wrapper
      vi.mocked(getDangerLevel).mockImplementation(() => {
        throw new Error('unexpected internal failure')
      })

      const canUseTool = makeCanUseTool()
      const result = await canUseTool('Write', {
        file_path: '/tmp/test.txt',
        content: 'data',
      })

      expect(result.behavior).toBe('deny')
      expect(result.message).toContain('Internal permission error')
    })

    it('logs the error when catching unexpected exceptions', async () => {
      vi.mocked(getDangerLevel).mockImplementation(() => {
        throw new Error('boom')
      })

      const canUseTool = makeCanUseTool()
      await canUseTool('Write', { file_path: '/tmp/x.txt', content: 'x' })

      expect(vi.mocked(log)).toHaveBeenCalledWith(
        expect.stringContaining('canUseTool error')
      )
    })

    it('catches errors in the AskUserQuestion branch when waitForQuestionResponse rejects', async () => {
      vi.mocked(waitForQuestionResponse).mockRejectedValue(new Error('IPC timeout'))

      const canUseTool = makeCanUseTool()
      const input = {
        questions: [
          {
            question: 'test',
            header: '',
            options: [
              { label: 'a', description: '' },
              { label: 'b', description: '' },
            ],
            multiSelect: false,
          },
        ],
      }

      const result = await canUseTool('AskUserQuestion', input)
      expect(result.behavior).toBe('deny')
      expect(result.message).toContain('Internal permission error')
    })

    it('catches errors in the MCP trust check branch', async () => {
      vi.mocked(parseMcpToolName).mockImplementation(() => {
        throw new TypeError('Cannot read properties of undefined')
      })

      const canUseTool = makeCanUseTool()
      const result = await canUseTool('mcp__broken__tool', {})
      expect(result.behavior).toBe('deny')
      expect(result.message).toContain('Internal permission error')
    })

    it('handles non-Error throws gracefully', async () => {
      vi.mocked(getDangerLevel).mockImplementation(() => {
        throw 'string error' // eslint-disable-line no-throw-literal
      })

      const canUseTool = makeCanUseTool()
      const result = await canUseTool('Write', {
        file_path: '/tmp/test.txt',
        content: 'data',
      })

      expect(result.behavior).toBe('deny')
      expect(result.message).toContain('Internal permission error')
    })

    it('AskUserQuestion with null input hits null guard (not try/catch)', async () => {
      // This verifies that null input is handled by the null guard, not by crash recovery.
      // The null guard is a deliberate check, the try/catch is a safety net.
      const canUseTool = makeCanUseTool()
      const result = await canUseTool('AskUserQuestion', null as any)

      // Should return deny (via null guard: !input?.questions?.length)
      expect(result.behavior).toBe('deny')
      // Should log the null guard message, not a try/catch error
      expect(vi.mocked(log)).toHaveBeenCalledWith(
        expect.stringContaining('AskUserQuestion')
      )
    })
  })
})
