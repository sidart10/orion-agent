/**
 * Command Executor V3 Tests
 * Phase 0: Registry Consolidation
 *
 * Tests that the executor correctly routes the renamed skill commands
 * (/capture, /triage, /review, /search) to the skill executor
 * instead of passing them to SDK.
 *
 * Test IDs: EXV3-{SEQ}
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

// Mock skill executor so we can verify routing
vi.mock('@/lib/slash-commands/skill-executor', () => ({
  isParaSkill: vi.fn((cmd: string) => {
    return ['/capture', '/triage', '/review', '/search'].includes(cmd)
  }),
  executeParaSkill: vi.fn().mockResolvedValue({ success: true, output: 'ok' }),
}))

import {
  executeCommand,
  executeCommandAsync,
  type CommandContext,
} from '@/lib/slash-commands/executor'
import { isParaSkill, executeParaSkill } from '@/lib/slash-commands/skill-executor'

describe('Command Executor V3: Renamed commands', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('executeCommand with new skill names', () => {
    it('EXV3-001: /capture is handled locally (not passed to SDK)', () => {
      const result = executeCommand('/capture test item', {})

      expect(result.handled).toBe(true)
      expect(result.passToSdk).toBe(false)
    })

    it('EXV3-002: /triage is handled locally', () => {
      const result = executeCommand('/triage', {})

      expect(result.handled).toBe(true)
      expect(result.passToSdk).toBe(false)
    })

    it('EXV3-003: /review is handled locally', () => {
      const result = executeCommand('/review weekly', {})

      expect(result.handled).toBe(true)
      expect(result.passToSdk).toBe(false)
    })

    it('EXV3-004: /search is handled locally', () => {
      const result = executeCommand('/search test query', {})

      expect(result.handled).toBe(true)
      expect(result.passToSdk).toBe(false)
    })
  })

  describe('executeCommandAsync with new skill names', () => {
    it('EXV3-010: /capture returns skill result', async () => {
      vi.mocked(executeParaSkill).mockResolvedValue({
        success: true,
        output: 'Captured',
      })

      const result = await executeCommandAsync('/capture test', {})

      expect(result.handled).toBe(true)
      expect(result.passToSdk).toBe(false)
      expect(result.skillResult).toBeDefined()
      expect(result.skillResult!.success).toBe(true)
    })
  })

  describe('Removed commands pass through to SDK', () => {
    it('EXV3-020: /config passes to SDK (not locally handled)', () => {
      const result = executeCommand('/config', {})

      expect(result.handled).toBe(false)
      expect(result.passToSdk).toBe(true)
    })

    it('EXV3-021: /help passes to SDK', () => {
      const result = executeCommand('/help', {})

      expect(result.handled).toBe(false)
      expect(result.passToSdk).toBe(true)
    })

    it('EXV3-022: /model passes to SDK', () => {
      const result = executeCommand('/model', {})

      expect(result.handled).toBe(false)
      expect(result.passToSdk).toBe(true)
    })
  })

  describe('Existing commands still work', () => {
    it('EXV3-030: /clear handled locally + passed to SDK (deferred)', () => {
      const mockClear = vi.fn()
      const result = executeCommand('/clear', { clearLocalMessages: mockClear })

      // Phase 3: /clear no longer calls clearLocalMessages directly —
      // side effects deferred until SDK confirms context reset
      expect(mockClear).not.toHaveBeenCalled()
      expect(result.handled).toBe(true)
      expect(result.passToSdk).toBe(true)
      expect(result.requiresConfirmation).toBe(true)
    })

    it('EXV3-031: /compact still passes to SDK', () => {
      const result = executeCommand('/compact', {})

      expect(result.handled).toBe(false)
      expect(result.passToSdk).toBe(true)
    })
  })
})
