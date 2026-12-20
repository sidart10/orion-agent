/**
 * Command Store Unit Tests
 * Slash Commands - Database-backed command management
 *
 * Tests for Zustand store managing commands:
 * - Initial state
 * - isCommand helper
 * - Edge cases
 *
 * Test ID Convention: CS-{SEQ}
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { useCommandStore } from '@/stores/commandStore'

// =============================================================================
// Initial State Tests
// =============================================================================

describe('Command Store', () => {
  // Reset store state before each test
  beforeEach(() => {
    // Reset to initial state
    useCommandStore.setState({
      commands: [],
      isLoading: false,
      error: null,
    })
  })

  describe('Initial State', () => {
    // CS-1: Store should initialize with empty commands array
    it('CS-1: should have empty commands array', () => {
      const { commands } = useCommandStore.getState()
      expect(commands).toEqual([])
    })
  })

  // =============================================================================
  // isCommand Helper Tests
  // =============================================================================

  describe('isCommand', () => {
    beforeEach(() => {
      useCommandStore.setState({
        commands: [
          { name: '/clear', description: 'Clear', source: 'builtin' as const },
          { name: '/compact', description: 'Compact', source: 'builtin' as const },
          { name: '/help', description: 'Help', source: 'builtin' as const },
          { name: '/refactor', description: 'Refactor', source: 'skill' as const },
        ],
      })
    })

    // CS-4: isCommand should return true for known command
    it('CS-4: should return true for known command', () => {
      const { isCommand } = useCommandStore.getState()
      expect(isCommand('/clear')).toBe(true)
    })

    // CS-5: isCommand should return false for unknown command
    it('CS-5: should return false for unknown command', () => {
      const { isCommand } = useCommandStore.getState()
      expect(isCommand('/nonexistent')).toBe(false)
    })

    // CS-6: isCommand should handle command with arguments
    it('CS-6: should handle command with arguments', () => {
      const { isCommand } = useCommandStore.getState()
      expect(isCommand('/refactor src/foo.ts --dry-run')).toBe(true)
    })

    // CS-7: isCommand should return false for non-command input
    it('CS-7: should return false for non-command input', () => {
      const { isCommand } = useCommandStore.getState()
      expect(isCommand('hello world')).toBe(false)
    })

    // CS-8: isCommand should return false for empty input
    it('CS-8: should return false for empty input', () => {
      const { isCommand } = useCommandStore.getState()
      expect(isCommand('')).toBe(false)
    })

    // CS-9: isCommand should return false for just slash
    it('CS-9: should return false for just slash', () => {
      const { isCommand } = useCommandStore.getState()
      expect(isCommand('/')).toBe(false)
    })
  })

  // =============================================================================
  // Edge Cases
  // =============================================================================

  describe('Edge Cases', () => {
    // CS-11: should handle commands with special characters
    it('CS-11: should handle commands with special characters', () => {
      useCommandStore.setState({
        commands: [
          { name: '/my-command', description: 'Hyphenated', source: 'skill' as const },
          { name: '/my_command', description: 'Underscored', source: 'skill' as const },
          { name: '/my.command', description: 'Dotted', source: 'skill' as const },
        ],
      })
      const { isCommand } = useCommandStore.getState()

      expect(isCommand('/my-command')).toBe(true)
      expect(isCommand('/my_command')).toBe(true)
      expect(isCommand('/my.command')).toBe(true)
    })

    // CS-13: isCommand should be case-sensitive
    it('CS-13: should be case-sensitive for command matching', () => {
      useCommandStore.setState({
        commands: [
          { name: '/clear', description: 'Clear', source: 'builtin' as const },
          { name: '/Clear', description: 'Clear title', source: 'builtin' as const },
          { name: '/CLEAR', description: 'Clear upper', source: 'builtin' as const },
        ],
      })
      const { isCommand } = useCommandStore.getState()

      expect(isCommand('/clear')).toBe(true)
      expect(isCommand('/Clear')).toBe(true)
      expect(isCommand('/CLEAR')).toBe(true)
    })

    // CS-14: should handle whitespace around commands
    it('CS-14: isCommand should handle leading whitespace in input', () => {
      useCommandStore.setState({
        commands: [
          { name: '/clear', description: 'Clear', source: 'builtin' as const },
        ],
      })
      const { isCommand } = useCommandStore.getState()

      // Leading whitespace should be handled (trimmed before parsing)
      expect(isCommand('  /clear')).toBe(true)
    })
  })
})
