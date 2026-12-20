/**
 * Command Store V2 Unit Tests (Database Integration)
 * Epic A5.7: Slash Command Registry - Phase 4
 *
 * TDD Phase: RED - Tests written FIRST, expected to FAIL until implementation.
 *
 * These tests verify the NEW database-integrated functionality:
 * - loadCommands() - Load from database via IPC
 * - upsertFromSdk() - Upsert SDK commands to database
 * - commands array - Database-backed command list
 * - Backward compatibility with V1 API
 *
 * Test ID Convention: CS2-{SEQ}
 */

import { describe, it, expect, beforeEach, vi, type Mock } from 'vitest'
import { useCommandStore } from '@/stores/commandStore'

// Mock the IPC functions
vi.mock('@/lib/ipc/slash-commands', () => ({
  getEnabledCommands: vi.fn(),
  upsertCommands: vi.fn(),
  toCommandInfo: vi.fn((record) => ({
    id: record.id,
    name: record.name,
    description: record.description ?? '',
    source: record.source,
    category: record.category,
    priority: record.priority,
  })),
}))

// Import mocked functions
import {
  getEnabledCommands,
  upsertCommands,
  toCommandInfo,
} from '@/lib/ipc/slash-commands'
import type { CommandRecord, UpsertCommandInput, CommandCategory } from '@/lib/ipc/slash-commands'

// =============================================================================
// Test Fixtures
// =============================================================================

const mockCommandRecords: CommandRecord[] = [
  {
    id: 1,
    name: '/clear',
    description: 'Clear conversation history',
    source: 'builtin',
    category: 'conversation',
    priority: 10,
    isEnabled: true,
    skillPath: null,
    createdAt: '2026-02-04T00:00:00Z',
    updatedAt: '2026-02-04T00:00:00Z',
  },
  {
    id: 2,
    name: '/compact',
    description: 'Compact conversation to save context',
    source: 'builtin',
    category: 'conversation',
    priority: 20,
    isEnabled: true,
    skillPath: null,
    createdAt: '2026-02-04T00:00:00Z',
    updatedAt: '2026-02-04T00:00:00Z',
  },
  {
    id: 3,
    name: '/help',
    description: 'Show available commands',
    source: 'builtin',
    category: 'help',
    priority: 100,
    isEnabled: true,
    skillPath: null,
    createdAt: '2026-02-04T00:00:00Z',
    updatedAt: '2026-02-04T00:00:00Z',
  },
]

const mockSdkCommandRecords: CommandRecord[] = [
  {
    id: 4,
    name: '/refactor',
    description: 'Refactor code in a file',
    source: 'sdk',
    category: 'custom',
    priority: 50,
    isEnabled: true,
    skillPath: null,
    createdAt: '2026-02-04T00:00:00Z',
    updatedAt: '2026-02-04T00:00:00Z',
  },
]

// =============================================================================
// V2 Store Tests
// =============================================================================

describe('Command Store V2 (Database Integration)', () => {
  beforeEach(() => {
    // Reset mocks
    vi.clearAllMocks()

    // Reset store state to initial state
    useCommandStore.setState({
      commands: [],
      isLoading: false,
      error: null,
    })
  })

  // ===========================================================================
  // Initial State Tests (V2)
  // ===========================================================================

  describe('Initial State (V2)', () => {
    // CS2-1: Store should have empty commands array
    it('CS2-1: should have empty commands array', () => {
      const state = useCommandStore.getState()
      expect(state.commands).toEqual([])
    })

    // CS2-2: Store should have isLoading false initially
    it('CS2-2: should have isLoading false initially', () => {
      const state = useCommandStore.getState()
      expect(state.isLoading).toBe(false)
    })

    // CS2-3: Store should have error null initially
    it('CS2-3: should have error null initially', () => {
      const state = useCommandStore.getState()
      expect(state.error).toBeNull()
    })

  })

  // ===========================================================================
  // loadCommands Tests
  // ===========================================================================

  describe('loadCommands', () => {
    // CS2-5: loadCommands should set isLoading to true initially
    it('CS2-5: should set isLoading to true initially', async () => {
      // Setup mock to delay so we can check loading state
      let resolvePromise: (value: CommandRecord[]) => void
      ;(getEnabledCommands as Mock).mockImplementation(
        () =>
          new Promise((resolve) => {
            resolvePromise = resolve
          })
      )

      const { loadCommands } = useCommandStore.getState()

      // Start loading but don't await
      const loadPromise = loadCommands()

      // Check isLoading is true while loading
      expect(useCommandStore.getState().isLoading).toBe(true)

      // Resolve and complete
      resolvePromise!(mockCommandRecords)
      await loadPromise
    })

    // CS2-6: loadCommands should fetch commands from database via IPC
    it('CS2-6: should fetch commands from database via IPC', async () => {
      ;(getEnabledCommands as Mock).mockResolvedValue(mockCommandRecords)

      const { loadCommands } = useCommandStore.getState()
      await loadCommands()

      expect(getEnabledCommands).toHaveBeenCalledTimes(1)
    })

    // CS2-7: loadCommands should convert CommandRecord to CommandInfo
    it('CS2-7: should convert CommandRecord to CommandInfo', async () => {
      ;(getEnabledCommands as Mock).mockResolvedValue(mockCommandRecords)

      const { loadCommands } = useCommandStore.getState()
      await loadCommands()

      expect(toCommandInfo).toHaveBeenCalledTimes(mockCommandRecords.length)
      expect(toCommandInfo).toHaveBeenCalledWith(mockCommandRecords[0])
    })

    // CS2-8: loadCommands should set isLoading to false after success
    it('CS2-8: should set isLoading to false after success', async () => {
      ;(getEnabledCommands as Mock).mockResolvedValue(mockCommandRecords)

      const { loadCommands } = useCommandStore.getState()
      await loadCommands()

      expect(useCommandStore.getState().isLoading).toBe(false)
    })

    // CS2-9: loadCommands should populate commands array with results
    it('CS2-9: should populate commands array with results', async () => {
      ;(getEnabledCommands as Mock).mockResolvedValue(mockCommandRecords)

      const { loadCommands } = useCommandStore.getState()
      await loadCommands()

      const { commands } = useCommandStore.getState()
      expect(commands).toHaveLength(mockCommandRecords.length)
      expect(commands[0]).toEqual({
        id: 1,
        name: '/clear',
        description: 'Clear conversation history',
        source: 'builtin',
        category: 'conversation',
        priority: 10,
      })
    })

    // CS2-10: loadCommands should set error on failure
    it('CS2-10: should set error on failure', async () => {
      const errorMessage = 'Database connection failed'
      ;(getEnabledCommands as Mock).mockRejectedValue(new Error(errorMessage))

      const { loadCommands } = useCommandStore.getState()
      await loadCommands()

      expect(useCommandStore.getState().error).toBe(errorMessage)
    })

    // CS2-11: loadCommands should set isLoading to false on failure
    it('CS2-11: should set isLoading to false on failure', async () => {
      ;(getEnabledCommands as Mock).mockRejectedValue(new Error('DB error'))

      const { loadCommands } = useCommandStore.getState()
      await loadCommands()

      expect(useCommandStore.getState().isLoading).toBe(false)
    })

    // CS2-12: loadCommands should clear previous error on success
    it('CS2-12: should clear previous error on success', async () => {
      // Set initial error state
      useCommandStore.setState({ error: 'Previous error' })

      ;(getEnabledCommands as Mock).mockResolvedValue(mockCommandRecords)

      const { loadCommands } = useCommandStore.getState()
      await loadCommands()

      expect(useCommandStore.getState().error).toBeNull()
    })
  })

  // ===========================================================================
  // upsertFromSdk Tests
  // ===========================================================================

  describe('upsertFromSdk', () => {
    const sdkCommandInputs: UpsertCommandInput[] = [
      {
        name: '/refactor',
        description: 'Refactor code in a file',
        source: 'sdk',
        category: 'custom',
        priority: 50,
      },
    ]

    // CS2-13: upsertFromSdk should call upsertCommands IPC with correct format
    it('CS2-13: should call upsertCommands IPC with correct format', async () => {
      ;(upsertCommands as Mock).mockResolvedValue(mockSdkCommandRecords)

      const { upsertFromSdk } = useCommandStore.getState()
      await upsertFromSdk(sdkCommandInputs)

      expect(upsertCommands).toHaveBeenCalledWith(sdkCommandInputs)
    })

    // CS2-14: upsertFromSdk should update commands array with returned records
    it('CS2-14: should update commands array with returned records', async () => {
      // Start with existing commands
      useCommandStore.setState({
        commands: [
          {
            id: 1,
            name: '/clear',
            description: 'Clear conversation',
            source: 'builtin' as const,
            category: 'conversation' as CommandCategory,
            priority: 10,
          },
        ],
      })

      ;(upsertCommands as Mock).mockResolvedValue(mockSdkCommandRecords)

      const { upsertFromSdk } = useCommandStore.getState()
      await upsertFromSdk(sdkCommandInputs)

      const { commands } = useCommandStore.getState()
      // Should include both existing and new commands
      expect(commands.some((c) => c.name === '/clear')).toBe(true)
      expect(commands.some((c) => c.name === '/refactor')).toBe(true)
    })

    // CS2-15: upsertFromSdk should set error on failure
    it('CS2-15: should set error on failure', async () => {
      const errorMessage = 'Upsert failed'
      ;(upsertCommands as Mock).mockRejectedValue(new Error(errorMessage))

      const { upsertFromSdk } = useCommandStore.getState()
      await upsertFromSdk(sdkCommandInputs)

      expect(useCommandStore.getState().error).toBe(errorMessage)
    })

    // CS2-16: upsertFromSdk should handle empty command array
    it('CS2-16: should handle empty command array', async () => {
      ;(upsertCommands as Mock).mockResolvedValue([])

      const { upsertFromSdk } = useCommandStore.getState()
      await upsertFromSdk([])

      expect(upsertCommands).toHaveBeenCalledWith([])
      expect(useCommandStore.getState().error).toBeNull()
    })

    // CS2-17: upsertFromSdk should update existing command if name matches
    it('CS2-17: should update existing command if name matches', async () => {
      useCommandStore.setState({
        commands: [
          {
            id: 4,
            name: '/refactor',
            description: 'Old description',
            source: 'sdk' as const,
            category: 'custom' as CommandCategory,
            priority: 50,
          },
        ],
      })

      const updatedRecord: CommandRecord[] = [
        {
          ...mockSdkCommandRecords[0],
          description: 'New description',
        },
      ]
      ;(upsertCommands as Mock).mockResolvedValue(updatedRecord)

      const { upsertFromSdk } = useCommandStore.getState()
      await upsertFromSdk(sdkCommandInputs)

      const { commands } = useCommandStore.getState()
      const refactorCmd = commands.find((c) => c.name === '/refactor')
      expect(refactorCmd?.description).toBe('New description')
    })
  })

  // ===========================================================================
  // getCommands (V2) Tests
  // ===========================================================================

  describe('getCommands (V2)', () => {
    beforeEach(() => {
      // Set up commands with different priorities
      useCommandStore.setState({
        commands: [
          {
            id: 3,
            name: '/help',
            description: 'Help',
            source: 'builtin' as const,
            category: 'help' as CommandCategory,
            priority: 100,
          },
          {
            id: 1,
            name: '/clear',
            description: 'Clear',
            source: 'builtin' as const,
            category: 'conversation' as CommandCategory,
            priority: 10,
          },
          {
            id: 2,
            name: '/compact',
            description: 'Compact',
            source: 'builtin' as const,
            category: 'conversation' as CommandCategory,
            priority: 20,
          },
        ],
      })
    })

    // CS2-18: getCommands should return commands sorted by priority
    it('CS2-18: should return commands sorted by priority (lower first)', () => {
      const { getCommands } = useCommandStore.getState()
      const commands = getCommands()

      expect(commands[0].name).toBe('/clear') // priority 10
      expect(commands[1].name).toBe('/compact') // priority 20
      expect(commands[2].name).toBe('/help') // priority 100
    })

    // CS2-19: getCommands should use alphabetical order as tiebreaker
    it('CS2-19: should use alphabetical order as tiebreaker', () => {
      useCommandStore.setState({
        commands: [
          {
            id: 3,
            name: '/zebra',
            description: 'Z',
            source: 'builtin' as const,
            priority: 10,
          },
          {
            id: 1,
            name: '/alpha',
            description: 'A',
            source: 'builtin' as const,
            priority: 10,
          },
          {
            id: 2,
            name: '/middle',
            description: 'M',
            source: 'builtin' as const,
            priority: 10,
          },
        ],
      })

      const { getCommands } = useCommandStore.getState()
      const commands = getCommands()

      expect(commands[0].name).toBe('/alpha')
      expect(commands[1].name).toBe('/middle')
      expect(commands[2].name).toBe('/zebra')
    })

    // CS2-20: getCommands should handle commands without priority
    it('CS2-20: should handle commands without priority (treat as lowest)', () => {
      useCommandStore.setState({
        commands: [
          {
            id: 1,
            name: '/high-priority',
            description: 'HP',
            source: 'builtin' as const,
            priority: 10,
          },
          {
            id: 2,
            name: '/no-priority',
            description: 'NP',
            source: 'sdk' as const,
            // No priority - should default to high value
          } as any, // Type coercion for missing priority
        ],
      })

      const { getCommands } = useCommandStore.getState()
      const commands = getCommands()

      expect(commands[0].name).toBe('/high-priority')
      expect(commands[1].name).toBe('/no-priority')
    })
  })

  // ===========================================================================
  // isCommand Tests
  // ===========================================================================

  describe('isCommand', () => {
    beforeEach(() => {
      useCommandStore.setState({
        commands: [
          {
            id: 1,
            name: '/clear',
            description: 'Clear',
            source: 'builtin' as const,
            priority: 10,
          },
          {
            id: 2,
            name: '/help',
            description: 'Help',
            source: 'builtin' as const,
            priority: 100,
          },
        ],
      })
    })

    // CS2-25: isCommand should check database commands
    it('CS2-25: should check database commands', () => {
      const { isCommand } = useCommandStore.getState()

      expect(isCommand('/clear')).toBe(true)
      expect(isCommand('/help')).toBe(true)
    })

    // CS2-26: isCommand should return true for loaded builtin commands
    it('CS2-26: should return true for loaded builtin commands', () => {
      const { isCommand } = useCommandStore.getState()

      // /clear is a builtin from database
      expect(isCommand('/clear')).toBe(true)
    })

    // CS2-28: isCommand should handle command with arguments
    it('CS2-28: should handle command with arguments', () => {
      const { isCommand } = useCommandStore.getState()

      expect(isCommand('/clear --force')).toBe(true)
      expect(isCommand('/help topic')).toBe(true)
    })
  })

  // ===========================================================================
  // clearError Tests
  // ===========================================================================

  describe('clearError', () => {
    // CS2-29: clearError should reset error to null
    it('CS2-29: should reset error to null', () => {
      useCommandStore.setState({ error: 'Some error' })

      const { clearError } = useCommandStore.getState()
      clearError()

      expect(useCommandStore.getState().error).toBeNull()
    })
  })

  // ===========================================================================
  // Combined Workflow Tests
  // ===========================================================================

  describe('Combined Workflow', () => {
    // CS2-30: should support full workflow: load -> upsert -> query
    it('CS2-30: should support full workflow: load -> upsert -> query', async () => {
      // 1. Load builtin commands from DB
      ;(getEnabledCommands as Mock).mockResolvedValue(mockCommandRecords)

      const { loadCommands } = useCommandStore.getState()
      await loadCommands()

      expect(useCommandStore.getState().commands).toHaveLength(3)

      // 2. Upsert SDK commands
      ;(upsertCommands as Mock).mockResolvedValue(mockSdkCommandRecords)

      const { upsertFromSdk } = useCommandStore.getState()
      await upsertFromSdk([
        { name: '/refactor', description: 'Refactor', source: 'sdk' },
      ])

      // 3. Query combined commands
      const { commands } = useCommandStore.getState()
      expect(commands.some((c) => c.name === '/clear')).toBe(true)
      expect(commands.some((c) => c.name === '/refactor')).toBe(true)

      // 4. Check isCommand works for all
      const { isCommand } = useCommandStore.getState()
      expect(isCommand('/clear')).toBe(true)
      expect(isCommand('/refactor')).toBe(true)
    })
  })
})
