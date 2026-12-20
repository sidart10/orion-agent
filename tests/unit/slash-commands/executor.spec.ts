/**
 * Slash Command Executor Tests
 * Epic A5: Slash Commands - Phase 2
 *
 * TDD Phase: RED - Tests written FIRST, expected to FAIL until implementation.
 *
 * Tests for executing commands with local side effects:
 * - /clear command behavior
 * - Passthrough to SDK
 * - Command execution results
 *
 * Test IDs: EX-1 through EX-6
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

// Import from the module that WILL exist after implementation
// This import will fail during TDD RED phase - that's expected
import {
  executeCommand,
  type CommandContext,
  type CommandResult,
} from '@/lib/slash-commands/executor'
import { COMMAND_MAP } from '@/lib/slash-commands/registry'

describe('Command Executor (Phase 2)', () => {
  describe('executeCommand', () => {
    it('EX-1: /clear returns correct execution result', () => {
      const mockClearFn = vi.fn()
      const context: CommandContext = { clearLocalMessages: mockClearFn }

      const result = executeCommand('/clear', context)

      // Phase 3: /clear is handled locally, passed to SDK, and deferred until SDK confirms
      expect(result).toEqual({
        handled: true,
        passToSdk: true,
        requiresConfirmation: true,
      })
    })

    it('EX-2: /clear does NOT call clearLocalMessages (deferred to SDK confirmation)', () => {
      const mockClearFn = vi.fn()
      const context: CommandContext = { clearLocalMessages: mockClearFn }

      executeCommand('/clear', context)

      // Phase 3: /clear no longer clears locally — the streaming machine handles it
      // after SDK confirms the context reset
      expect(mockClearFn).not.toHaveBeenCalled()
    })

    it('EX-3: /compact returns SDK-only result', () => {
      // /compact has no frontend side effects, just passes to SDK
      const context: CommandContext = {}

      const result = executeCommand('/compact', context)

      expect(result).toEqual({
        handled: false,
        passToSdk: true,
      })
    })

    it('EX-4: unknown command passed to SDK', () => {
      // Custom/unknown commands should be passed to SDK for Claude to handle
      const context: CommandContext = {}

      const result = executeCommand('/some-custom-command', context)

      expect(result).toEqual({
        handled: false,
        passToSdk: true,
      })
    })

    it('EX-5: executeCommand with context does not call local handlers for /clear', () => {
      // Phase 3: /clear defers side effects to streaming machine
      const mockClearFn = vi.fn()
      const mockAdditionalFn = vi.fn()
      const context: CommandContext = {
        clearLocalMessages: mockClearFn,
        additionalAction: mockAdditionalFn,
      }

      const result = executeCommand('/clear', context)

      // Neither handler should be called — side effects deferred
      expect(mockClearFn).not.toHaveBeenCalled()
      expect(result.requiresConfirmation).toBe(true)
    })

    it('EX-6: /clear execution is synchronous (returns immediately)', () => {
      // /clear should execute synchronously (no async needed)
      const mockClearFn = vi.fn()
      const context: CommandContext = { clearLocalMessages: mockClearFn }

      const result = executeCommand('/clear', context)

      // Result should be immediately available (not a Promise)
      expect(result).toBeDefined()
      expect(result.handled).toBe(true)
      expect(result.requiresConfirmation).toBe(true)

      // Phase 3: clearLocalMessages is NOT called (deferred)
      expect(mockClearFn).not.toHaveBeenCalled()
    })
  })

  describe('SDK Passthrough Commands', () => {
    it('EX-3a: /help returns SDK-only result', () => {
      const result = executeCommand('/help', {})
      expect(result).toEqual({ handled: false, passToSdk: true })
    })

    it('EX-3b: /config returns SDK-only result', () => {
      const result = executeCommand('/config', {})
      expect(result).toEqual({ handled: false, passToSdk: true })
    })

    it('EX-3c: /cost returns SDK-only result', () => {
      const result = executeCommand('/cost', {})
      expect(result).toEqual({ handled: false, passToSdk: true })
    })

    it('EX-3d: /model returns SDK-only result', () => {
      const result = executeCommand('/model', {})
      expect(result).toEqual({ handled: false, passToSdk: true })
    })
  })

  describe('Command with Arguments', () => {
    it('EX-4a: custom command with arguments passed to SDK', () => {
      const result = executeCommand('/refactor src/foo.ts --dry-run', {})
      expect(result).toEqual({ handled: false, passToSdk: true })
    })

    it('EX-4b: /clear with arguments defers clear and passes to SDK', () => {
      const mockClearFn = vi.fn()
      const context: CommandContext = { clearLocalMessages: mockClearFn }

      const result = executeCommand('/clear all', context)

      // Phase 3: /clear no longer clears locally
      expect(mockClearFn).not.toHaveBeenCalled()
      // Passes to SDK with requiresConfirmation
      expect(result.passToSdk).toBe(true)
      expect(result.requiresConfirmation).toBe(true)
    })
  })

  describe('Edge Cases', () => {
    it('handles missing clearLocalMessages in context for /clear', () => {
      // If context doesn't have clearLocalMessages, /clear should not throw
      const context: CommandContext = {}

      // Should not throw
      expect(() => executeCommand('/clear', context)).not.toThrow()

      const result = executeCommand('/clear', context)
      expect(result.passToSdk).toBe(true)
    })

    it('handles empty command string', () => {
      const result = executeCommand('', {})
      // Empty string should be passed through (SDK will handle gracefully)
      expect(result).toEqual({ handled: false, passToSdk: true })
    })

    it('handles just slash', () => {
      const result = executeCommand('/', {})
      expect(result).toEqual({ handled: false, passToSdk: true })
    })

    it('handles command with leading/trailing whitespace', () => {
      const mockClearFn = vi.fn()
      const context: CommandContext = { clearLocalMessages: mockClearFn }

      // Implementation should trim before processing
      const result = executeCommand('  /clear  ', context)

      // Phase 3: /clear defers side effects
      expect(mockClearFn).not.toHaveBeenCalled()
      expect(result.handled).toBe(true)
      expect(result.requiresConfirmation).toBe(true)
    })

    it('is case-sensitive for command names', () => {
      const mockClearFn = vi.fn()
      const context: CommandContext = { clearLocalMessages: mockClearFn }

      // /CLEAR should not be recognized as /clear
      const result = executeCommand('/CLEAR', context)

      // Should NOT call clearLocalMessages (unrecognized command)
      expect(mockClearFn).not.toHaveBeenCalled()
      // But should still pass to SDK (Claude may handle it)
      expect(result.passToSdk).toBe(true)
    })
  })

  describe('T1: Skill Name Rewrite (effectiveInput)', () => {
    it('EX-7a: /brief has no effectiveInput (name matches skill)', () => {
      const result = executeCommand('/brief', {})
      expect(result.passToSdk).toBe(true)
      expect(result.effectiveInput).toBeUndefined()
    })

    it('EX-7b: a registry entry with skillName rewrites effectiveInput', () => {
      const name = '/ex7b-alias'
      COMMAND_MAP.set(name, {
        ...[...COMMAND_MAP.values()][0],
        name,
        skillName: 'ex7b-target-skill',
      })
      try {
        const result = executeCommand(`${name} deep dive on auth`, {})
        expect(result.passToSdk).toBe(true)
        expect(result.effectiveInput).toBe('/ex7b-target-skill deep dive on auth')
      } finally {
        COMMAND_MAP.delete(name)
      }
    })

    it('EX-7c: /brief has no effectiveInput (no skillName)', () => {
      const result = executeCommand('/brief', {})
      expect(result.passToSdk).toBe(true)
      expect(result.effectiveInput).toBeUndefined()
    })

    it('EX-7d: removed commands (/continuity, /handoff, /resume, /overview) pass through without rewrite', () => {
      // These aliases were removed from the registry -- they are now unknown commands
      for (const cmd of ['/continuity', '/handoff', '/resume', '/overview']) {
        const result = executeCommand(cmd, {})
        expect(result.passToSdk).toBe(true)
        expect(result.effectiveInput).toBeUndefined()
      }
    })
  })

  describe('Return Type Contract', () => {
    it('always returns an object with handled and passToSdk', () => {
      const commands = ['/clear', '/compact', '/unknown', '', '/', '/help']

      for (const cmd of commands) {
        const result = executeCommand(cmd, {})

        expect(result).toHaveProperty('handled')
        expect(result).toHaveProperty('passToSdk')
        expect(typeof result.handled).toBe('boolean')
        expect(typeof result.passToSdk).toBe('boolean')
      }
    })

    it('passToSdk is always true (all commands go to SDK)', () => {
      // All commands, whether handled locally or not, should be passed to SDK
      const commands = ['/clear', '/compact', '/unknown', '/refactor file.ts']

      for (const cmd of commands) {
        const result = executeCommand(cmd, {})
        expect(result.passToSdk).toBe(true)
      }
    })
  })
})
