/**
 * Slash Commands IPC Wrapper Tests
 *
 * TDD Test Plan Reference: Epic A5.7 - Slash Command Registry (Phase 3)
 *
 * These tests verify:
 * - All IPC wrappers call invoke with correct parameters
 * - Error handling propagates correctly
 * - Type conversions between CommandRecord and CommandInfo
 *
 * RED Phase TDD: These tests will FAIL until implementation exists.
 * The module @/lib/ipc/slash-commands does NOT exist yet.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// =============================================================================
// Mock Setup
// =============================================================================

// Mock Tauri invoke
const mockInvoke = vi.fn()

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}))

// =============================================================================
// Type Definitions (for test clarity - these will come from types.ts)
// =============================================================================

/**
 * Extended CommandInfo with full database fields.
 * These types mirror what the Rust backend will return.
 */
type CommandSource = 'builtin' | 'sdk' | 'skill' | 'custom' | 'frontend'
type CommandCategory =
  | 'conversation'
  | 'git'
  | 'testing'
  | 'navigation'
  | 'settings'
  | 'help'
  | 'custom'

interface CommandRecord {
  id: number
  name: string
  description: string | null
  source: CommandSource
  category: CommandCategory | null
  priority: number
  isEnabled: boolean
  skillPath: string | null
  createdAt: string
  updatedAt: string
}

// =============================================================================
// Test Fixtures
// =============================================================================

const createMockCommandRecord = (overrides: Partial<CommandRecord> = {}): CommandRecord => ({
  id: 1,
  name: '/test',
  description: 'Test command description',
  source: 'builtin',
  category: 'conversation',
  priority: 100,
  isEnabled: true,
  skillPath: null,
  createdAt: '2026-02-04T10:00:00Z',
  updatedAt: '2026-02-04T10:00:00Z',
  ...overrides,
})

// =============================================================================
// Tests
// =============================================================================

describe('Slash Commands IPC Wrappers', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockInvoke.mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.resetModules()
  })

  // ===========================================================================
  // 3.1 getEnabledCommands Tests
  // ===========================================================================

  describe('getEnabledCommands', () => {
    it('calls invoke with correct command name', async () => {
      // Import from the NOT-YET-EXISTING module
      const { getEnabledCommands } = await import('@/lib/ipc/slash-commands')
      mockInvoke.mockResolvedValue([])

      await getEnabledCommands()

      expect(mockInvoke).toHaveBeenCalledWith('get_enabled_commands')
    })

    it('returns array of CommandRecord objects', async () => {
      const { getEnabledCommands } = await import('@/lib/ipc/slash-commands')
      const mockCommands = [
        createMockCommandRecord({ id: 1, name: '/clear' }),
        createMockCommandRecord({ id: 2, name: '/help' }),
      ]
      mockInvoke.mockResolvedValue(mockCommands)

      const result = await getEnabledCommands()

      expect(result).toHaveLength(2)
      expect(result[0].name).toBe('/clear')
      expect(result[1].name).toBe('/help')
    })

    it('returns empty array when no commands exist', async () => {
      const { getEnabledCommands } = await import('@/lib/ipc/slash-commands')
      mockInvoke.mockResolvedValue([])

      const result = await getEnabledCommands()

      expect(result).toEqual([])
    })

    it('propagates invoke errors', async () => {
      const { getEnabledCommands } = await import('@/lib/ipc/slash-commands')
      mockInvoke.mockRejectedValue(new Error('Database connection failed'))

      await expect(getEnabledCommands()).rejects.toThrow('Database connection failed')
    })
  })

  // ===========================================================================
  // 3.2 getAllCommands Tests
  // ===========================================================================

  describe('getAllCommands', () => {
    it('calls invoke with correct command name', async () => {
      const { getAllCommands } = await import('@/lib/ipc/slash-commands')
      mockInvoke.mockResolvedValue([])

      await getAllCommands()

      expect(mockInvoke).toHaveBeenCalledWith('get_all_commands')
    })

    it('returns both enabled and disabled commands', async () => {
      const { getAllCommands } = await import('@/lib/ipc/slash-commands')
      const mockCommands = [
        createMockCommandRecord({ id: 1, name: '/clear', isEnabled: true }),
        createMockCommandRecord({ id: 2, name: '/deprecated', isEnabled: false }),
      ]
      mockInvoke.mockResolvedValue(mockCommands)

      const result = await getAllCommands()

      expect(result).toHaveLength(2)
      expect(result[0].isEnabled).toBe(true)
      expect(result[1].isEnabled).toBe(false)
    })

    it('returns empty array when no commands exist', async () => {
      const { getAllCommands } = await import('@/lib/ipc/slash-commands')
      mockInvoke.mockResolvedValue([])

      const result = await getAllCommands()

      expect(result).toEqual([])
    })
  })

  // ===========================================================================
  // 3.3 upsertCommands Tests
  // ===========================================================================

  describe('upsertCommands', () => {
    it('calls invoke with commands array', async () => {
      const { upsertCommands } = await import('@/lib/ipc/slash-commands')
      const commandsToUpsert = [
        { name: '/custom1', description: 'Custom command 1', source: 'sdk' as const },
        { name: '/custom2', description: 'Custom command 2', source: 'skill' as const },
      ]
      mockInvoke.mockResolvedValue([])

      await upsertCommands(commandsToUpsert)

      expect(mockInvoke).toHaveBeenCalledWith('upsert_commands', {
        commands: commandsToUpsert,
      })
    })

    it('returns updated list of enabled commands', async () => {
      const { upsertCommands } = await import('@/lib/ipc/slash-commands')
      const mockReturnCommands = [
        createMockCommandRecord({ id: 1, name: '/custom1' }),
        createMockCommandRecord({ id: 2, name: '/custom2' }),
      ]
      mockInvoke.mockResolvedValue(mockReturnCommands)

      const result = await upsertCommands([
        { name: '/custom1', description: 'Test 1', source: 'sdk' as const },
      ])

      expect(result).toHaveLength(2)
    })

    it('handles empty array input', async () => {
      const { upsertCommands } = await import('@/lib/ipc/slash-commands')
      mockInvoke.mockResolvedValue([])

      const result = await upsertCommands([])

      expect(mockInvoke).toHaveBeenCalledWith('upsert_commands', { commands: [] })
      expect(result).toEqual([])
    })

    it('propagates invoke errors', async () => {
      const { upsertCommands } = await import('@/lib/ipc/slash-commands')
      mockInvoke.mockRejectedValue(new Error('Invalid command format'))

      await expect(
        upsertCommands([{ name: '/invalid', description: '', source: 'sdk' as const }])
      ).rejects.toThrow('Invalid command format')
    })
  })

  // ===========================================================================
  // 3.4 toggleCommand Tests
  // ===========================================================================

  describe('toggleCommand', () => {
    it('calls invoke with id and isEnabled=true', async () => {
      const { toggleCommand } = await import('@/lib/ipc/slash-commands')

      await toggleCommand(42, true)

      expect(mockInvoke).toHaveBeenCalledWith('toggle_command', {
        id: 42,
        isEnabled: true,
      })
    })

    it('calls invoke with id and isEnabled=false', async () => {
      const { toggleCommand } = await import('@/lib/ipc/slash-commands')

      await toggleCommand(42, false)

      expect(mockInvoke).toHaveBeenCalledWith('toggle_command', {
        id: 42,
        isEnabled: false,
      })
    })

    it('returns void on success', async () => {
      const { toggleCommand } = await import('@/lib/ipc/slash-commands')
      mockInvoke.mockResolvedValue(undefined)

      const result = await toggleCommand(1, true)

      expect(result).toBeUndefined()
    })

    it('propagates errors for non-existent command', async () => {
      const { toggleCommand } = await import('@/lib/ipc/slash-commands')
      mockInvoke.mockRejectedValue(new Error('Command not found'))

      await expect(toggleCommand(999, true)).rejects.toThrow('Command not found')
    })
  })

  // ===========================================================================
  // 3.5 updateCommand Tests
  // ===========================================================================

  describe('updateCommand', () => {
    it('calls invoke with full update payload', async () => {
      const { updateCommand } = await import('@/lib/ipc/slash-commands')

      await updateCommand(1, {
        description: 'Updated description',
        category: 'testing',
        priority: 50,
      })

      expect(mockInvoke).toHaveBeenCalledWith('update_command', {
        id: 1,
        description: 'Updated description',
        category: 'testing',
        priority: 50,
      })
    })

    it('handles partial update with only description', async () => {
      const { updateCommand } = await import('@/lib/ipc/slash-commands')

      await updateCommand(1, { description: 'New description only' })

      expect(mockInvoke).toHaveBeenCalledWith('update_command', {
        id: 1,
        description: 'New description only',
        category: undefined,
        priority: undefined,
      })
    })

    it('handles partial update with only category', async () => {
      const { updateCommand } = await import('@/lib/ipc/slash-commands')

      await updateCommand(1, { category: 'git' })

      expect(mockInvoke).toHaveBeenCalledWith('update_command', {
        id: 1,
        description: undefined,
        category: 'git',
        priority: undefined,
      })
    })

    it('handles partial update with only priority', async () => {
      const { updateCommand } = await import('@/lib/ipc/slash-commands')

      await updateCommand(1, { priority: 200 })

      expect(mockInvoke).toHaveBeenCalledWith('update_command', {
        id: 1,
        description: undefined,
        category: undefined,
        priority: 200,
      })
    })

    it('returns void on success', async () => {
      const { updateCommand } = await import('@/lib/ipc/slash-commands')
      mockInvoke.mockResolvedValue(undefined)

      const result = await updateCommand(1, { description: 'test' })

      expect(result).toBeUndefined()
    })

    it('propagates errors', async () => {
      const { updateCommand } = await import('@/lib/ipc/slash-commands')
      mockInvoke.mockRejectedValue(new Error('Command not found'))

      await expect(updateCommand(999, { description: 'test' })).rejects.toThrow('Command not found')
    })
  })

  // ===========================================================================
  // 3.6 deleteCommand Tests
  // ===========================================================================

  describe('deleteCommand', () => {
    it('calls invoke with command id', async () => {
      const { deleteCommand } = await import('@/lib/ipc/slash-commands')

      await deleteCommand(42)

      expect(mockInvoke).toHaveBeenCalledWith('delete_command', { id: 42 })
    })

    it('returns void on success', async () => {
      const { deleteCommand } = await import('@/lib/ipc/slash-commands')
      mockInvoke.mockResolvedValue(undefined)

      const result = await deleteCommand(1)

      expect(result).toBeUndefined()
    })

    it('propagates "not deletable" errors for builtin commands', async () => {
      const { deleteCommand } = await import('@/lib/ipc/slash-commands')
      mockInvoke.mockRejectedValue(new Error('Cannot delete builtin command'))

      await expect(deleteCommand(1)).rejects.toThrow('Cannot delete builtin command')
    })

    it('propagates "not found" errors', async () => {
      const { deleteCommand } = await import('@/lib/ipc/slash-commands')
      mockInvoke.mockRejectedValue(new Error('Command not found'))

      await expect(deleteCommand(999)).rejects.toThrow('Command not found')
    })
  })

  // ===========================================================================
  // 3.7 toCommandInfo Tests (Helper Function)
  // ===========================================================================

  describe('toCommandInfo', () => {
    it('converts CommandRecord to CommandInfo with all fields', async () => {
      const { toCommandInfo } = await import('@/lib/ipc/slash-commands')
      const record = createMockCommandRecord({
        id: 1,
        name: '/test',
        description: 'Test description',
        source: 'builtin',
        category: 'conversation',
        priority: 100,
      })

      const info = toCommandInfo(record)

      expect(info).toEqual({
        name: '/test',
        description: 'Test description',
        source: 'builtin',
        category: 'conversation',
        priority: 100,
        id: 1,
      })
    })

    it('handles null description', async () => {
      const { toCommandInfo } = await import('@/lib/ipc/slash-commands')
      const record = createMockCommandRecord({
        id: 2,
        name: '/nodesc',
        description: null,
      })

      const info = toCommandInfo(record)

      // Should convert null to empty string for UI display
      expect(info.description).toBe('')
    })

    it('handles null category', async () => {
      const { toCommandInfo } = await import('@/lib/ipc/slash-commands')
      const record = createMockCommandRecord({
        id: 3,
        name: '/nocat',
        category: null,
      })

      const info = toCommandInfo(record)

      expect(info.category).toBeUndefined()
    })

    it('preserves source correctly for all source types', async () => {
      const { toCommandInfo } = await import('@/lib/ipc/slash-commands')

      const sources: CommandSource[] = ['builtin', 'sdk', 'skill', 'custom', 'frontend']

      for (const source of sources) {
        const record = createMockCommandRecord({ source })
        const info = toCommandInfo(record)
        expect(info.source).toBe(source)
      }
    })

    it('preserves id for database reference', async () => {
      const { toCommandInfo } = await import('@/lib/ipc/slash-commands')
      const record = createMockCommandRecord({ id: 999 })

      const info = toCommandInfo(record)

      expect(info.id).toBe(999)
    })
  })

  // ===========================================================================
  // 3.8 Edge Cases and Integration Tests
  // ===========================================================================

  describe('Edge Cases', () => {
    it('handles special characters in command names', async () => {
      const { getEnabledCommands } = await import('@/lib/ipc/slash-commands')
      mockInvoke.mockResolvedValue([
        createMockCommandRecord({ name: '/test-command' }),
        createMockCommandRecord({ name: '/test_command' }),
        createMockCommandRecord({ name: '/test:command' }),
      ])

      const result = await getEnabledCommands()

      expect(result).toHaveLength(3)
      expect(result.map((c) => c.name)).toEqual(['/test-command', '/test_command', '/test:command'])
    })

    it('handles very long descriptions', async () => {
      const { updateCommand } = await import('@/lib/ipc/slash-commands')
      const longDescription = 'A'.repeat(1000)

      await updateCommand(1, { description: longDescription })

      expect(mockInvoke).toHaveBeenCalledWith('update_command', {
        id: 1,
        description: longDescription,
        category: undefined,
        priority: undefined,
      })
    })

    it('handles batch upsert with mixed sources', async () => {
      const { upsertCommands } = await import('@/lib/ipc/slash-commands')
      const mixedCommands = [
        { name: '/sdk-cmd', description: 'From SDK', source: 'sdk' as const },
        { name: '/skill-cmd', description: 'From skill', source: 'skill' as const },
        { name: '/custom-cmd', description: 'Custom', source: 'custom' as const },
      ]
      mockInvoke.mockResolvedValue([])

      await upsertCommands(mixedCommands)

      expect(mockInvoke).toHaveBeenCalledWith('upsert_commands', {
        commands: mixedCommands,
      })
    })

    it('handles priority values at boundaries', async () => {
      const { updateCommand } = await import('@/lib/ipc/slash-commands')

      // Test minimum priority
      await updateCommand(1, { priority: 0 })
      expect(mockInvoke).toHaveBeenLastCalledWith('update_command', {
        id: 1,
        description: undefined,
        category: undefined,
        priority: 0,
      })

      // Test maximum priority
      await updateCommand(1, { priority: 999 })
      expect(mockInvoke).toHaveBeenLastCalledWith('update_command', {
        id: 1,
        description: undefined,
        category: undefined,
        priority: 999,
      })
    })
  })
})
