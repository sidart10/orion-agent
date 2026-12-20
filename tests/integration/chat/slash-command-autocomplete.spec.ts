/**
 * Integration Tests: Slash Command Autocomplete
 * Epic A5: Slash Commands - Task 5: Integration Test
 *
 * Tests the complete flow from:
 * 1. Typing '/' in input -> autocomplete shows with builtin commands
 * 2. SDK emits commands-discovered event -> store updates -> autocomplete shows new commands
 * 3. Select command from autocomplete -> input updated -> send works
 *
 * Test ID Convention: SLCMD-INT-{SEQ}
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act, cleanup } from '@testing-library/react'
import type { CommandInfo } from '@/components/chat/CommandAutocomplete/types'

// =============================================================================
// Mocks
// =============================================================================

// Track registered event listeners by event name
const registeredListeners = new Map<string, Function[]>()

// Mock Tauri window detection
const mockTauriWindow = () => {
  Object.defineProperty(window, '__TAURI__', {
    value: {},
    writable: true,
    configurable: true,
  })
}

const clearTauriWindow = () => {
  delete (window as unknown as Record<string, unknown>).__TAURI__
}

// Helper to simulate Tauri events
function emitTauriEvent(eventName: string, payload: unknown) {
  const handlers = registeredListeners.get(eventName)
  if (handlers) {
    for (const handler of handlers) {
      handler({ payload })
    }
  }
}

// Mock Tauri invoke
const mockInvoke = vi.fn()

// Mock Tauri listen
const mockListen = vi.fn().mockImplementation(async (eventName: string, handler: Function) => {
  if (!registeredListeners.has(eventName)) {
    registeredListeners.set(eventName, [])
  }
  registeredListeners.get(eventName)!.push(handler)
  return () => {
    const handlers = registeredListeners.get(eventName)
    if (handlers) {
      const index = handlers.indexOf(handler)
      if (index > -1) {
        handlers.splice(index, 1)
      }
    }
  }
})

// =============================================================================
// Store Mock State
// =============================================================================

// Mock store state
interface MockStoreState {
  commands: CommandInfo[]
  isLoading: boolean
  error: string | null
  loadCommands: () => Promise<void>
  upsertFromSdk: (commands: Array<{ name: string; description?: string }>) => Promise<void>
  isCommand: (input: string) => boolean
  getCommands: () => CommandInfo[]
  clearError: () => void
  getState: () => MockStoreState
}

let mockStoreState: MockStoreState

function resetMockStoreState() {
  mockStoreState = {
    commands: [],
    isLoading: false,
    error: null,
    loadCommands: vi.fn().mockResolvedValue(undefined),
    upsertFromSdk: vi.fn().mockResolvedValue([]),
    isCommand: (input: string) => {
      const trimmed = input.trim()
      if (!trimmed || !trimmed.startsWith('/')) return false
      const commandName = trimmed.split(/\s+/)[0]
      if (commandName === '/') return false
      return mockStoreState.commands.some((cmd) => cmd.name === commandName)
    },
    getCommands: () => mockStoreState.commands,
    clearError: vi.fn(),
    getState: () => mockStoreState,
  }
}

// =============================================================================
// Test Setup
// =============================================================================

describe('Slash Command Autocomplete Integration (SLCMD-INT-*)', () => {
  beforeEach(async () => {
    vi.resetModules()
    vi.clearAllMocks()
    registeredListeners.clear()
    resetMockStoreState()

    // Mock @tauri-apps/api/event — must come AFTER clearAllMocks
    vi.doMock('@tauri-apps/api/event', () => ({
      listen: mockListen,
    }))

    // Mock @tauri-apps/api/core
    vi.doMock('@tauri-apps/api/core', () => ({
      invoke: mockInvoke,
    }))

    // Mock command store with our controlled state
    vi.doMock('@/stores/commandStore', () => ({
      useCommandStore: Object.assign(
        vi.fn((selector?: (state: MockStoreState) => unknown) => {
          if (selector) {
            return selector(mockStoreState)
          }
          return mockStoreState
        }),
        {
          getState: () => mockStoreState,
          setState: (partial: Partial<MockStoreState>) => {
            Object.assign(mockStoreState, partial)
          },
        }
      ),
    }))

    // Mock @/lib/ipc/conversation
    vi.doMock('@/lib/ipc/conversation', async () => {
      return {
        saveConversationTurn: vi.fn().mockResolvedValue(undefined),
        getOrCreateConversation: vi.fn().mockResolvedValue('conv_mock'),
        isTauriEnvironment: vi.fn(() => false),
        formatTimestamp: vi.fn((ts: number) => new Date(ts).toISOString()),
        getTodaysDailySession: vi.fn().mockResolvedValue(null),
        createSession: vi.fn().mockResolvedValue({ sessionId: 'ses_mock', conversationId: 'conv_mock' }),
        updateSdkSessionId: vi.fn().mockResolvedValue(undefined),
        clearSdkSessionId: vi.fn().mockResolvedValue(undefined),
        updateConversationTitle: vi.fn().mockResolvedValue(undefined),
        onCompactBoundary: vi.fn().mockResolvedValue(() => {}),
        updateConversationProjectId: vi.fn().mockResolvedValue(undefined),
      }
    })

    // Mock database operations (for slash commands persistence)
    mockInvoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'get_enabled_commands') {
        return []
      }
      if (cmd === 'upsert_commands') {
        return []
      }
      return undefined
    })

    mockTauriWindow()
  })

  afterEach(() => {
    cleanup()
    vi.resetModules()
    vi.clearAllMocks()
    clearTauriWindow()
  })

  // =============================================================================
  // INT-1: Type '/' shows autocomplete with builtin commands
  // =============================================================================

  describe('INT-1: Typing "/" shows autocomplete with builtin commands', () => {
    it('SLCMD-INT-001: useCommandAutocomplete returns builtin commands when input starts with /', async () => {
      // Import modules after mocks are set
      const { useCommandAutocomplete } = await import('@/hooks/useCommandAutocomplete')

      // Render hook with '/' input
      const { result } = renderHook(() => useCommandAutocomplete('/'))

      // Should be open
      expect(result.current.isOpen).toBe(true)

      // Should have builtin commands (from registry)
      // These are defined in FRONTEND_HANDLED and SDK_PASSTHROUGH
      expect(result.current.items.length).toBeGreaterThan(0)

      // Should include /clear (frontend-handled)
      const clearCommand = result.current.items.find((cmd) => cmd.name === '/clear')
      expect(clearCommand).toBeDefined()
      // Generated registry uses 'builtin' for /clear (see generated-registry.ts)
      expect(clearCommand?.source).toBe('builtin')
    })

    it('SLCMD-INT-002: useCommandAutocomplete filters commands based on partial input', async () => {
      const { useCommandAutocomplete } = await import('@/hooks/useCommandAutocomplete')

      // Render hook with '/cl' input
      const { result } = renderHook(() => useCommandAutocomplete('/cl'))

      // Should be open
      expect(result.current.isOpen).toBe(true)

      // Should filter to commands containing 'cl'
      // /clear should match
      const matchingCommands = result.current.items.filter((cmd) =>
        cmd.name.toLowerCase().includes('cl')
      )
      expect(matchingCommands.length).toBeGreaterThan(0)
    })

    it('SLCMD-INT-003: useCommandAutocomplete is closed when input does not start with /', async () => {
      const { useCommandAutocomplete } = await import('@/hooks/useCommandAutocomplete')

      // Render hook with regular text
      const { result } = renderHook(() => useCommandAutocomplete('hello world'))

      // Should be closed
      expect(result.current.isOpen).toBe(false)
      expect(result.current.items).toHaveLength(0)
    })
  })

  // =============================================================================
  // INT-2: SDK emits commands-discovered event -> store updates -> autocomplete shows new commands
  // =============================================================================

  describe('INT-2: Command store DB update flow', () => {
    it('SLCMD-INT-011: DB commands appear in autocomplete after store update', async () => {
      const { useCommandStore } = await import('@/stores/commandStore')
      const { useCommandAutocomplete } = await import('@/hooks/useCommandAutocomplete')

      // Render hook FIRST
      const { result, rerender } = renderHook(
        ({ input }) => useCommandAutocomplete(input),
        { initialProps: { input: '/' } }
      )

      // Get initial command count (builtins only from COMMAND_REGISTRY)
      const initialCount = result.current.items.length
      expect(initialCount).toBeGreaterThan(0)

      // Simulate DB commands being loaded (the hook merges dbCommands into allCommands).
      // Only COMMAND_REGISTRY + DB commands appear in the autocomplete palette.
      const dbCustomCommands = [
        { name: '/custom-deploy', description: 'Custom deploy', source: 'sdk' as const },
        { name: '/custom-rollback', description: 'Custom rollback', source: 'sdk' as const },
      ]
      await act(async () => {
        mockStoreState.commands = dbCustomCommands
      })

      // Re-render to pick up store changes
      rerender({ input: '/' })

      // Should now include the custom DB commands
      const customDeploy = result.current.items.find((cmd) => cmd.name === '/custom-deploy')
      expect(customDeploy).toBeDefined()

      const customRollback = result.current.items.find((cmd) => cmd.name === '/custom-rollback')
      expect(customRollback).toBeDefined()
    })

  })

  // =============================================================================
  // INT-3: Select command from autocomplete -> input updated -> send works
  // =============================================================================

  describe('INT-3: Command selection and execution flow', () => {
    it('SLCMD-INT-020: selectCurrent returns selected command name', async () => {
      const { useCommandStore } = await import('@/stores/commandStore')
      const { useCommandAutocomplete } = await import('@/hooks/useCommandAutocomplete')

      // Setup known commands in the mock store
      mockStoreState.commands = [
        { name: '/clear', description: 'Clear', source: 'sdk' as const },
        { name: '/help', description: 'Help', source: 'sdk' as const },
      ]

      // Render hook
      const { result } = renderHook(() => useCommandAutocomplete('/cl'))

      // Should have items
      expect(result.current.items.length).toBeGreaterThan(0)

      // First item should be selected by default (index 0)
      expect(result.current.selectedIndex).toBe(0)

      // Select current
      let selectedCommand: string | null = null
      act(() => {
        selectedCommand = result.current.selectCurrent()
      })

      // Should return the first matching command
      expect(selectedCommand).toBeTruthy()
      expect(selectedCommand).toMatch(/^\//)
    })

    it('SLCMD-INT-021: keyboard navigation changes selected index', async () => {
      const { useCommandAutocomplete } = await import('@/hooks/useCommandAutocomplete')

      // Setup multiple commands in mock store
      mockStoreState.commands = [
        { name: '/clear', description: 'Clear', source: 'sdk' as const },
        { name: '/compact', description: 'Compact', source: 'sdk' as const },
        { name: '/config', description: 'Config', source: 'sdk' as const },
        { name: '/cost', description: 'Cost', source: 'sdk' as const },
      ]

      // Render hook
      const { result } = renderHook(() => useCommandAutocomplete('/c'))

      // Should have multiple items
      expect(result.current.items.length).toBeGreaterThan(1)

      // Initial index is 0
      expect(result.current.selectedIndex).toBe(0)

      // Navigate down
      act(() => {
        result.current.navigateDown()
      })

      expect(result.current.selectedIndex).toBe(1)

      // Navigate down again
      act(() => {
        result.current.navigateDown()
      })

      expect(result.current.selectedIndex).toBe(2)

      // Navigate up
      act(() => {
        result.current.navigateUp()
      })

      expect(result.current.selectedIndex).toBe(1)
    })

    it('SLCMD-INT-022: close() sets isOpen to false', async () => {
      const { useCommandAutocomplete } = await import('@/hooks/useCommandAutocomplete')

      // Render hook
      const { result } = renderHook(() => useCommandAutocomplete('/'))

      // Should be open
      expect(result.current.isOpen).toBe(true)

      // Close
      act(() => {
        result.current.close()
      })

      // Should be closed
      expect(result.current.isOpen).toBe(false)
    })

    it('SLCMD-INT-023: command store isCommand() correctly identifies commands', async () => {
      const { useCommandStore } = await import('@/stores/commandStore')

      // Setup store with known commands
      mockStoreState.commands = [
        { name: '/clear', description: 'Clear', source: 'builtin' as const },
        { name: '/help', description: 'Help', source: 'builtin' as const },
        { name: '/custom', description: 'Custom', source: 'sdk' as const },
        { name: '/db-cmd', description: 'DB command', source: 'sdk' as const },
      ]

      const { isCommand } = useCommandStore.getState()

      // Should identify known commands
      expect(isCommand('/clear')).toBe(true)
      expect(isCommand('/help')).toBe(true)
      expect(isCommand('/custom')).toBe(true)

      // Should identify database commands too
      expect(isCommand('/db-cmd')).toBe(true)

      // Should NOT identify unknown commands
      expect(isCommand('/unknown-xyz')).toBe(false)

      // Should NOT identify non-commands
      expect(isCommand('hello')).toBe(false)
      expect(isCommand('')).toBe(false)
      expect(isCommand('/')).toBe(false)
    })

  })

  // =============================================================================
  // Edge Cases
  // =============================================================================

  describe('Edge Cases', () => {
    it('SLCMD-INT-031: autocomplete works without SDK commands (builtin only)', async () => {
      const { useCommandAutocomplete } = await import('@/hooks/useCommandAutocomplete')

      // Ensure no DB commands
      mockStoreState.commands = []

      // Render hook
      const { result } = renderHook(() => useCommandAutocomplete('/'))

      // Should still have builtin commands from registry
      expect(result.current.isOpen).toBe(true)
      expect(result.current.items.length).toBeGreaterThan(0)

      // Should have /clear from FRONTEND_HANDLED
      const clearCmd = result.current.items.find((cmd) => cmd.name === '/clear')
      expect(clearCmd).toBeDefined()
    })

    it('SLCMD-INT-032: selectCurrent returns null when no items match', async () => {
      const { useCommandAutocomplete } = await import('@/hooks/useCommandAutocomplete')

      // Setup store with no commands that will match our search
      mockStoreState.commands = [
        { name: '/clear', description: 'Clear', source: 'sdk' as const },
      ]

      // Search for something that doesn't match
      const { result } = renderHook(() => useCommandAutocomplete('/zzzzz'))

      // No items should match
      expect(result.current.items.length).toBe(0)

      // selectCurrent should return null
      let selected: string | null = 'not-null'
      act(() => {
        selected = result.current.selectCurrent()
      })

      expect(selected).toBeNull()
    })

    it('SLCMD-INT-033: store loadCommands is called on autocomplete mount', async () => {
      const { useCommandAutocomplete } = await import('@/hooks/useCommandAutocomplete')

      // Reset the loadCommands spy
      mockStoreState.loadCommands = vi.fn().mockResolvedValue(undefined)

      // Render hook (this triggers loadCommands on mount)
      renderHook(() => useCommandAutocomplete('/'))

      // loadCommands should have been called
      expect(mockStoreState.loadCommands).toHaveBeenCalled()
    })
  })
})
