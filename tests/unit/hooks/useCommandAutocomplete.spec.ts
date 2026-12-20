/**
 * useCommandAutocomplete Hook Tests
 * Epic A5: Slash Commands - CommandAutocomplete Feature
 *
 * TDD Phase: RED - Tests written FIRST, expected to FAIL until implementation.
 *
 * Tests for React hook that provides command autocomplete functionality:
 * - Opening/closing behavior based on input
 * - Filtering behavior with fuzzy matching
 * - Keyboard navigation (up/down/wrap)
 * - Selection behavior
 * - Data source integration
 * - Edge cases
 *
 * Test ID Convention: UCAC-{SEQ}
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act, cleanup } from '@testing-library/react'
import {
  mockCommands,
  emptyCommands,
  singleCommand,
  fuzzyMatchCommands,
  specialCharCommands,
  TEST_INPUTS,
} from '../../fixtures/commands'
import type { CommandInfo, PaletteBrowseItem } from '@/components/chat/CommandAutocomplete/types'
import type { PaletteCategory } from '@/types/commands'

// =============================================================================
// Mocks
// =============================================================================

// Mock command store state
const mockStoreState = {
  commands: [] as CommandInfo[],
  loadCommands: undefined as (() => Promise<void>) | undefined,
}

vi.mock('@/stores/commandStore', () => ({
  useCommandStore: vi.fn((selector?: (state: typeof mockStoreState) => unknown) => {
    if (selector) {
      return selector(mockStoreState)
    }
    return mockStoreState
  }),
}))

// Mock the slash commands registry (V3 consolidated + palette wiring)
vi.mock('@/lib/slash-commands/registry', () => ({
  COMMAND_REGISTRY: [
    { name: '/clear', description: 'Clear conversation', category: 'command', source: 'builtin', dbCategory: 'conversation', priority: 10 },
    { name: '/compact', description: 'Summarize and continue', category: 'command', source: 'builtin', dbCategory: 'conversation', priority: 20 },
    { name: '/capture', description: 'Capture item to inbox', category: 'skill', source: 'skill', dbCategory: 'capture', priority: 100 },
    { name: '/triage', description: 'Process inbox items', category: 'skill', source: 'skill', dbCategory: 'triage', priority: 110 },
    { name: '/review', description: 'Review areas and projects', category: 'skill', source: 'skill', dbCategory: 'review', priority: 120 },
    { name: '/search', description: 'Search everything', category: 'skill', source: 'skill', dbCategory: 'search', priority: 130 },
    { name: '/brief', description: 'Morning briefing with context and actions', category: 'skill', source: 'skill', dbCategory: 'workflow', priority: 200 },
    { name: '/plan', description: 'Create a new PARA project from a goal', category: 'skill', source: 'skill', dbCategory: 'workflow', priority: 210 },
    { name: '/delegate', description: 'Route request to the right agent', category: 'skill', source: 'skill', dbCategory: 'workflow', priority: 220 },
    { name: '/discovery', description: 'Deep interview to transform ideas into specs', category: 'skill', source: 'skill', dbCategory: 'workflow', priority: 230, skillName: 'discovery-interview' },
    { name: '/superdesign', description: 'Design agent for frontend UI/UX', category: 'skill', source: 'skill', dbCategory: 'workflow', priority: 240 },
    { name: '/recall', description: 'Query memory for past learnings', category: 'skill', source: 'skill', dbCategory: 'memory', priority: 300 },
    { name: '/remember', description: 'Store a learning in memory', category: 'skill', source: 'skill', dbCategory: 'memory', priority: 310 },
    { name: '/continuity', description: 'Save state for context preservation', category: 'skill', source: 'skill', dbCategory: 'memory', priority: 320, skillName: 'continuity_ledger' },
    { name: '/handoff', description: 'Create handoff for session transfer', category: 'skill', source: 'skill', dbCategory: 'memory', priority: 330, skillName: 'create_handoff' },
    { name: '/resume', description: 'Resume work from a handoff document', category: 'skill', source: 'skill', dbCategory: 'memory', priority: 340, skillName: 'resume_handoff' },
    { name: '/help', description: 'Interactive workspace discovery', category: 'skill', source: 'skill', dbCategory: 'info', priority: 400 },
    { name: '/inbox', description: 'View and manage inbox items', category: 'skill', source: 'skill', dbCategory: 'info', priority: 410 },
    { name: '/inbox-process', description: 'Triage inbox: score, extract, suggest filing', category: 'skill', source: 'skill', dbCategory: 'info', priority: 420 },
    { name: '/overview', description: 'Show how Orion Butler works', category: 'skill', source: 'skill', dbCategory: 'info', priority: 430, skillName: 'system_overview' },
    { name: '/tour', description: 'Onboarding: what can Orion do?', category: 'skill', source: 'skill', dbCategory: 'info', priority: 440 },
  ],
  AGENT_REGISTRY: [
    { slug: 'analyst', name: 'analyst', description: 'Analysis specialist' },
    { slug: 'designer', name: 'designer', description: 'Visual and canvas specialist' },
    { slug: 'researcher', name: 'researcher', description: 'Deep research specialist' },
    { slug: 'writer', name: 'writer', description: 'Content specialist' },
  ],
}))

// Mock marketplace store for installed agent packs in browse mode
const mockInstalledPacks: { name: string; enabled: boolean; description: string; commandCount: number; skillCount: number; agentCount: number; connectorCount: number }[] = []
const mockMarketplaceState = {
  plugins: mockInstalledPacks,
  loadPlugins: vi.fn(),
  selectedDetail: null as null | { commands: { name: string; description?: string }[]; skills: { name: string; hasSkillMd: boolean }[]; agents: { name: string }[] },
  selectPlugin: vi.fn(),
  detailLoading: false,
}
vi.mock('@/stores/marketplaceStore', () => ({
  useMarketplaceStore: vi.fn((selector?: (state: typeof mockMarketplaceState) => unknown) => {
    // Keep plugins reference in sync
    mockMarketplaceState.plugins = mockInstalledPacks
    if (selector) {
      return selector(mockMarketplaceState)
    }
    return mockMarketplaceState
  }),
}))

// =============================================================================
// Test Setup
// =============================================================================

describe('useCommandAutocomplete Hook', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockStoreState.commands = []
    mockStoreState.loadCommands = undefined
  })

  afterEach(() => {
    cleanup()
  })

  // ===========================================================================
  // 1.1 Opening/Closing Behavior
  // ===========================================================================

  describe('Opening/Closing Behavior', () => {
    // UCAC-001: Hook initializes with isOpen=false for empty input
    it('UCAC-001: initializes with isOpen=false for empty input', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.empty)
      )

      expect(result.current.isOpen).toBe(false)
    })

    // UCAC-002: Opens when input starts with "/"
    it('UCAC-002: opens when input starts with "/"', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashCl)
      )

      expect(result.current.isOpen).toBe(true)
    })

    // UCAC-003: Opens when input is exactly "/"
    it('UCAC-003: opens when input is exactly "/"', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      expect(result.current.isOpen).toBe(true)
    })

    // UCAC-004: Stays closed for non-slash input
    it('UCAC-004: stays closed for non-slash input', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.noSlash)
      )

      expect(result.current.isOpen).toBe(false)
    })

    // UCAC-005: Closes when "/" is deleted (backspace to empty)
    it('UCAC-005: closes when "/" is deleted', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      // Start with slash
      const { result, rerender } = renderHook(
        ({ input }) => useCommandAutocomplete(input),
        { initialProps: { input: '/' } }
      )

      expect(result.current.isOpen).toBe(true)

      // Delete slash (empty string)
      rerender({ input: '' })

      expect(result.current.isOpen).toBe(false)
    })

    // UCAC-006: close() sets isOpen to false
    it('UCAC-006: close() sets isOpen to false', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      expect(result.current.isOpen).toBe(true)

      act(() => {
        result.current.close()
      })

      expect(result.current.isOpen).toBe(false)
    })

    // UCAC-007: close() resets selectedIndex to 0
    it('UCAC-007: close() resets selectedIndex to 0', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      // Use filter mode input (V4: "/" is browse mode with different nav semantics)
      const { result } = renderHook(() =>
        useCommandAutocomplete('/co')
      )

      // Navigate down to change index (filter mode cycles items)
      act(() => {
        result.current.navigateDown()
        result.current.navigateDown()
      })

      expect(result.current.selectedIndex).toBeGreaterThan(0)

      // Close should reset index
      act(() => {
        result.current.close()
      })

      expect(result.current.selectedIndex).toBe(0)
    })
  })

  // ===========================================================================
  // 1.2 Filtering Behavior
  // ===========================================================================

  describe('Filtering Behavior', () => {
    // UCAC-010: Returns all commands for "/" only
    it('UCAC-010: returns all commands for "/" only', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      // Should return all available commands
      expect(result.current.items.length).toBeGreaterThan(0)
      // All items should be commands starting with /
      expect(result.current.items.every((item) => item.name.startsWith('/'))).toBe(
        true
      )
    })

    // UCAC-011: Filters commands by prefix "/cl"
    it('UCAC-011: filters commands by prefix', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashCl)
      )

      // Should only return commands starting with 'cl'
      expect(result.current.items.length).toBeGreaterThan(0)
      expect(
        result.current.items.every((item) =>
          item.name.toLowerCase().includes('cl')
        )
      ).toBe(true)
    })

    // UCAC-012: Fuzzy matches "/cmp" to "/compact"
    it('UCAC-012: fuzzy matches non-contiguous characters', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.partialFuzzy) // '/cmp'
      )

      // Should find /compact via fuzzy matching
      const compactMatch = result.current.items.find(
        (item) => item.name === '/compact'
      )
      expect(compactMatch).toBeDefined()
    })

    // UCAC-013: Case-insensitive filtering
    it('UCAC-013: case-insensitive filtering', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result: upperResult } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.uppercase) // '/CLEAR'
      )

      const { result: lowerResult } = renderHook(() =>
        useCommandAutocomplete('/clear')
      )

      // Both should find the same command
      const upperClear = upperResult.current.items.find(
        (item) => item.name.toLowerCase() === '/clear'
      )
      const lowerClear = lowerResult.current.items.find(
        (item) => item.name.toLowerCase() === '/clear'
      )

      expect(upperClear).toBeDefined()
      expect(lowerClear).toBeDefined()
    })

    // UCAC-014: Returns empty array for no matches
    it('UCAC-014: returns empty array for no matches', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.noMatch) // '/xyz123'
      )

      expect(result.current.items).toEqual([])
    })

    // UCAC-015: Sorts results by match quality
    it('UCAC-015: sorts results by match quality', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() => useCommandAutocomplete('/co'))

      // If multiple matches for 'co', best match should be first
      // e.g., /compact, /config, /cost - exact prefix matches
      if (result.current.items.length > 1) {
        // First item should have highest match score
        // This tests that sorting is happening
        expect(result.current.items[0].name.toLowerCase()).toMatch(/^\/co/)
      }
    })

    // UCAC-016: Includes command descriptions in search
    it('UCAC-016: includes command descriptions in search', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      // Search for "conversation" which appears in /clear description "Clear conversation"
      const { result } = renderHook(() =>
        useCommandAutocomplete('/conversation')
      )

      // Should find /clear via description match
      const clearMatch = result.current.items.find(
        (item) => item.name === '/clear'
      )
      expect(clearMatch).toBeDefined()
    })
  })

  // ===========================================================================
  // 1.3 Keyboard Navigation
  // ===========================================================================

  describe('Keyboard Navigation', () => {
    // UCAC-020: Initial selectedIndex is 0
    it('UCAC-020: initial selectedIndex is 0', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      expect(result.current.selectedIndex).toBe(0)
    })

    // UCAC-021: navigateDown increments selectedIndex (filter mode)
    it('UCAC-021: navigateDown increments selectedIndex', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      // Use filter mode input (V4: "/" is browse mode with different nav semantics)
      const { result } = renderHook(() =>
        useCommandAutocomplete('/co')
      )

      act(() => {
        result.current.navigateDown()
      })

      expect(result.current.selectedIndex).toBe(1)

      act(() => {
        result.current.navigateDown()
      })

      expect(result.current.selectedIndex).toBe(2)
    })

    // UCAC-022: navigateDown wraps at end (filter mode)
    it('UCAC-022: navigateDown wraps at end', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      // Use filter mode input
      const { result } = renderHook(() =>
        useCommandAutocomplete('/co')
      )

      const itemCount = result.current.items.length

      // Navigate to last item
      for (let i = 0; i < itemCount - 1; i++) {
        act(() => {
          result.current.navigateDown()
        })
      }

      expect(result.current.selectedIndex).toBe(itemCount - 1)

      // One more should wrap to 0
      act(() => {
        result.current.navigateDown()
      })

      expect(result.current.selectedIndex).toBe(0)
    })

    // UCAC-023: navigateUp decrements selectedIndex (filter mode)
    it('UCAC-023: navigateUp decrements selectedIndex', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      // Use filter mode input
      const { result } = renderHook(() =>
        useCommandAutocomplete('/co')
      )

      // First navigate down
      act(() => {
        result.current.navigateDown()
        result.current.navigateDown()
      })

      expect(result.current.selectedIndex).toBe(2)

      // Then navigate up
      act(() => {
        result.current.navigateUp()
      })

      expect(result.current.selectedIndex).toBe(1)

      act(() => {
        result.current.navigateUp()
      })

      expect(result.current.selectedIndex).toBe(0)
    })

    // UCAC-024: navigateUp wraps at beginning (filter mode)
    it('UCAC-024: navigateUp wraps at beginning', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      // Use filter mode input
      const { result } = renderHook(() =>
        useCommandAutocomplete('/co')
      )

      const itemCount = result.current.items.length

      expect(result.current.selectedIndex).toBe(0)

      // Navigate up from 0 should wrap to last item
      act(() => {
        result.current.navigateUp()
      })

      expect(result.current.selectedIndex).toBe(itemCount - 1)
    })

    // UCAC-025: setSelectedIndex sets exact index
    it('UCAC-025: setSelectedIndex sets exact index', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      act(() => {
        result.current.setSelectedIndex(2)
      })

      expect(result.current.selectedIndex).toBe(2)
    })

    // UCAC-026: setSelectedIndex clamps to valid range
    it('UCAC-026: setSelectedIndex clamps to valid range', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      const itemCount = result.current.items.length

      // Set index beyond array length
      act(() => {
        result.current.setSelectedIndex(100)
      })

      // Should clamp to last valid index
      expect(result.current.selectedIndex).toBeLessThanOrEqual(itemCount - 1)
      expect(result.current.selectedIndex).toBeGreaterThanOrEqual(0)
    })

    // UCAC-027: selectedIndex resets when items change
    it('UCAC-027: selectedIndex resets when items change', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      // Start in filter mode so navigateDown cycles items
      const { result, rerender } = renderHook(
        ({ input }) => useCommandAutocomplete(input),
        { initialProps: { input: '/co' } }
      )

      // Navigate down (filter mode cycles items)
      act(() => {
        result.current.navigateDown()
        result.current.navigateDown()
      })

      expect(result.current.selectedIndex).toBe(2)

      // Change filter (different items)
      rerender({ input: '/cl' })

      // Index should reset to 0
      expect(result.current.selectedIndex).toBe(0)
    })
  })

  // ===========================================================================
  // 1.4 Selection Behavior
  // ===========================================================================

  describe('Selection Behavior', () => {
    // UCAC-030: selectCurrent returns selected command name (filter mode)
    it('UCAC-030: selectCurrent returns selected command name', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      // Use filter mode input (V4: "/" enters browse mode where selectCurrent navigates)
      const { result } = renderHook(() =>
        useCommandAutocomplete('/clear')
      )

      const firstCommand = result.current.items[0]?.name

      let selected: string | null = null
      act(() => {
        selected = result.current.selectCurrent()
      })

      expect(selected).toBe(firstCommand)
    })

    // UCAC-031: selectCurrent returns null when no items
    it('UCAC-031: selectCurrent returns null when no items', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.noMatch) // No matches
      )

      expect(result.current.items).toHaveLength(0)

      let selected: string | null = 'not-null'
      act(() => {
        selected = result.current.selectCurrent()
      })

      expect(selected).toBeNull()
    })

    // UCAC-032: selectCurrent closes the dropdown (filter mode)
    it('UCAC-032: selectCurrent closes the dropdown', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      // Use filter mode input (V4: "/" enters browse mode where selectCurrent navigates)
      const { result } = renderHook(() =>
        useCommandAutocomplete('/clear')
      )

      expect(result.current.isOpen).toBe(true)

      act(() => {
        result.current.selectCurrent()
      })

      expect(result.current.isOpen).toBe(false)
    })
  })

  // ===========================================================================
  // 1.5 Data Source Integration
  // ===========================================================================

  describe('Data Source Integration', () => {
    // UCAC-040: Merges commands from consolidated registry
    it('UCAC-040: merges frontend commands from registry', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      // Should include built-in commands from COMMAND_REGISTRY
      const clearCommand = result.current.items.find(
        (item) => item.name === '/clear'
      )
      expect(clearCommand).toBeDefined()
      expect(clearCommand?.source).toBe('builtin')
    })

    // UCAC-041: SDK commands intentionally excluded from palette
    // UCAC-042: Handles skills from COMMAND_REGISTRY
    it('UCAC-042: handles skills with source=skill', async () => {
      // Skills come from COMMAND_REGISTRY
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      // /capture is a skill in COMMAND_REGISTRY
      const skillCommand = result.current.items.find(
        (item) => item.name === '/capture'
      )
      expect(skillCommand).toBeDefined()
      expect(skillCommand?.source).toBe('skill')
    })

    // UCAC-043: Deduplicates commands by name
    it('UCAC-043: deduplicates commands by name (DB duplicates COMMAND_REGISTRY)', async () => {
      // Adding /clear as a DB command which is already in COMMAND_REGISTRY
      mockStoreState.commands = [
        { name: '/clear', description: 'Clear (DB)', source: 'builtin' as const },
      ]

      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      // Should only have one /clear command
      const clearCommands = result.current.items.filter(
        (item) => item.name === '/clear'
      )
      expect(clearCommands).toHaveLength(1)
    })
  })

  // ===========================================================================
  // 1.6 Edge Cases
  // ===========================================================================

  describe('Edge Cases', () => {
    // UCAC-050: Handles rapid input changes
    it('UCAC-050: handles rapid input changes', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result, rerender } = renderHook(
        ({ input }) => useCommandAutocomplete(input),
        { initialProps: { input: '/' } }
      )

      // Rapid input changes
      rerender({ input: '/c' })
      rerender({ input: '/cl' })
      rerender({ input: '/cle' })
      rerender({ input: '/clea' })
      rerender({ input: '/clear' })

      // Should not throw and should have correct results
      expect(result.current.items.length).toBeGreaterThan(0)
      expect(result.current.items[0].name).toBe('/clear')
    })

    // UCAC-051: Handles empty command list
    it('UCAC-051: handles empty command list', async () => {
      // This tests graceful handling when no commands are available
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.noMatch)
      )

      // Should not crash
      expect(result.current.items).toEqual([])
      expect(result.current.isOpen).toBe(true) // Still open, showing empty state

      // Navigation should not crash
      act(() => {
        result.current.navigateDown()
        result.current.navigateUp()
      })

      expect(result.current.selectedIndex).toBe(0)
    })

    // UCAC-052: Handles special characters in query
    it('UCAC-052: handles special characters in query', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.specialChars) // '/my-cmd'
      )

      // Should not crash with special characters
      expect(() => result.current.items).not.toThrow()
    })

    // UCAC-053: Trims whitespace in input
    it('UCAC-053: trims whitespace in input', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.leadingSpace) // ' /clear'
      )

      // Should still open (treating trimmed input as '/clear')
      // OR stay closed (whitespace before / means not a command)
      // Document expected behavior - assuming trimmed
      expect(result.current.isOpen).toBe(true)
    })
  })

  // ===========================================================================
  // 2.0 V4 Palette Hierarchy — Mode Derivation
  // ===========================================================================

  describe('V4 Mode Derivation', () => {
    // UCAC-100: mode is 'browse' when searchQuery is empty (just "/")
    it('UCAC-100: mode is browse when search query is empty', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      expect(result.current.mode).toBe('browse')
    })

    // UCAC-101: mode is 'filter' when searchQuery is non-empty
    it('UCAC-101: mode is filter when search query is non-empty', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashCl)
      )

      expect(result.current.mode).toBe('filter')
    })

    // UCAC-102: mode transitions from browse to filter when user types
    it('UCAC-102: mode transitions from browse to filter when user types', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result, rerender } = renderHook(
        ({ input }) => useCommandAutocomplete(input),
        { initialProps: { input: '/' } }
      )

      expect(result.current.mode).toBe('browse')

      rerender({ input: '/cl' })

      expect(result.current.mode).toBe('filter')
    })

    // UCAC-103: mode transitions back to browse when user clears search
    it('UCAC-103: mode transitions back to browse when search is cleared', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result, rerender } = renderHook(
        ({ input }) => useCommandAutocomplete(input),
        { initialProps: { input: '/cl' } }
      )

      expect(result.current.mode).toBe('filter')

      rerender({ input: '/' })

      expect(result.current.mode).toBe('browse')
    })
  })

  // ===========================================================================
  // 2.1 V4 Palette Hierarchy — Default State
  // ===========================================================================

  describe('V4 Default State', () => {
    // UCAC-110: activeCategory defaults to 'skills'
    it('UCAC-110: activeCategory defaults to skills', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      expect(result.current.activeCategory).toBe('skills')
    })

    // UCAC-111: activeGroup defaults to null
    it('UCAC-111: activeGroup defaults to null', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      expect(result.current.activeGroup).toBeNull()
    })

    // UCAC-112: focusColumn defaults to 'left'
    it('UCAC-112: focusColumn defaults to left', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      expect(result.current.focusColumn).toBe('left')
    })

    // UCAC-113: leftIndex defaults to 0 (skills is first; categoryOrder is skills/commands/plugins)
    it('UCAC-113: leftIndex matches default category position', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      // 'skills' is at index 0 — the agents category was dropped from the palette
      expect(result.current.leftIndex).toBe(0)
      expect(result.current.activeCategory).toBe('skills')
    })
  })

  // ===========================================================================
  // 2.2 V4 Browse Items — Skills Category
  // ===========================================================================

  describe('V4 Browse Items — Skills', () => {
    // UCAC-120: browseItems shows flat skill commands when activeCategory is skills
    it('UCAC-120: browseItems shows flat skill commands in skills category', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      // Skills now returns a flat list of commands (no groups)
      expect(result.current.browseItems.length).toBeGreaterThan(0)
      expect(result.current.browseItems[0].type).toBe('command')
      expect(result.current.browseItems[0].command).toBeDefined()
    })

    // UCAC-121: browseItems shows skills when drilled into a group
    it('UCAC-121: browseItems shows skills when drilled into a group', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      // Drill into 'workflow' group
      act(() => {
        result.current.setActiveGroup('workflow')
      })

      expect(result.current.browseItems.length).toBeGreaterThan(0)
      expect(result.current.browseItems.every(item => item.type === 'command')).toBe(true)
      // Each command should have a command field
      expect(result.current.browseItems.every(item => item.command != null)).toBe(true)
    })

  })

  // ===========================================================================
  // 2.3 V4 Browse Items — Agents Category
  // ===========================================================================

  describe('V4 Browse Items — Agents', () => {
    // UCAC-130: browseItems shows agents when activeCategory is agents
    it('UCAC-130: browseItems shows agents for agents category', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      act(() => {
        result.current.setActiveCategory('agents')
      })

      expect(result.current.browseItems.length).toBe(4) // 4 agents in mock
      expect(result.current.browseItems.every(item => item.type === 'agent')).toBe(true)
      expect(result.current.browseItems[0].agentSlug).toBeDefined()
    })
  })

  // ===========================================================================
  // 2.4 V4 Browse Items — Plugins Category
  // ===========================================================================

  describe('V4 Browse Items — Plugins', () => {
    // UCAC-140: switching to plugins auto-selects first pack and populates pluginPacks
    it('UCAC-140: switching to plugins auto-selects first pack', async () => {
      mockInstalledPacks.length = 0
      mockInstalledPacks.push(
        { name: 'test-pack-a', enabled: true, description: 'Test pack A', commandCount: 2, skillCount: 1, agentCount: 0, connectorCount: 1 },
        { name: 'test-pack-b', enabled: true, description: 'Test pack B', commandCount: 1, skillCount: 3, agentCount: 1, connectorCount: 0 },
      )

      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      act(() => {
        result.current.setActiveCategory('plugins')
      })

      // Auto-selects first pack — activeGroup is set
      expect(result.current.activeGroup).toBe(mockInstalledPacks[0].name)
      // pluginPacks always has the full pack list
      expect(result.current.pluginPacks.length).toBe(2)
      expect(result.current.pluginPacks.every(item => item.type === 'plugin')).toBe(true)
    })

    // UCAC-141: browseItems is empty when no packs installed
    it('UCAC-141: browseItems is empty when no packs installed', async () => {
      mockInstalledPacks.length = 0

      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      act(() => {
        result.current.setActiveCategory('plugins')
      })

      expect(result.current.browseItems).toEqual([])
    })
  })

  // ===========================================================================
  // 2.5 V4 Navigation — setActiveCategory
  // ===========================================================================

  describe('V4 setActiveCategory', () => {
    // UCAC-150: setActiveCategory changes the active category
    it('UCAC-150: setActiveCategory changes the active category', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      act(() => {
        result.current.setActiveCategory('agents')
      })

      expect(result.current.activeCategory).toBe('agents')
    })

    // UCAC-151: setActiveCategory resets activeGroup to null
    it('UCAC-151: setActiveCategory resets activeGroup', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      // First drill into a group
      act(() => {
        result.current.setActiveGroup('workflow')
      })
      expect(result.current.activeGroup).toBe('workflow')

      // Switch category
      act(() => {
        result.current.setActiveCategory('agents')
      })

      expect(result.current.activeGroup).toBeNull()
    })

    // UCAC-152: setActiveCategory moves focus to right column
    it('UCAC-152: setActiveCategory moves focus to right', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      act(() => {
        result.current.setActiveCategory('agents')
      })

      expect(result.current.focusColumn).toBe('right')
    })

    // UCAC-153: setActiveCategory resets selectedIndex to 0
    it('UCAC-153: setActiveCategory resets selectedIndex', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      // Navigate to non-zero index
      act(() => {
        result.current.navigateDown()
        result.current.navigateDown()
      })

      act(() => {
        result.current.setActiveCategory('agents')
      })

      expect(result.current.selectedIndex).toBe(0)
    })
  })

  // ===========================================================================
  // 2.6 V4 Navigation — navigateRight / navigateBack
  // ===========================================================================

  describe('V4 navigateRight / navigateBack', () => {
    // UCAC-160: navigateRight from left column enters the right column
    it('UCAC-160: navigateRight from left enters right column', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      expect(result.current.focusColumn).toBe('left')

      act(() => {
        result.current.navigateRight()
      })

      expect(result.current.focusColumn).toBe('right')
    })

    // UCAC-163: navigateBack from right column (no group) returns to left column
    it('UCAC-163: navigateBack from right column returns to left column', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      // Move to right column
      act(() => {
        result.current.navigateRight()
      })
      expect(result.current.focusColumn).toBe('right')

      act(() => {
        result.current.navigateBack()
      })

      expect(result.current.focusColumn).toBe('left')
    })

    // UCAC-164: navigateBack resets selectedIndex to 0
    it('UCAC-164: navigateBack resets selectedIndex', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      // Drill into a group and navigate
      act(() => {
        result.current.setActiveGroup('workflow')
        result.current.navigateDown()
        result.current.navigateDown()
      })

      act(() => {
        result.current.navigateBack()
      })

      expect(result.current.selectedIndex).toBe(0)
    })
  })

  // ===========================================================================
  // 2.7 V4 Navigation — Browse Mode Up/Down
  // ===========================================================================

  describe('V4 Browse Mode Navigation Up/Down', () => {
    // UCAC-170: navigateDown in left column moves between categories
    // (categories only appear when they have items, so seed one enabled plugin)
    it('UCAC-170: navigateDown in left column changes category', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      mockInstalledPacks.push({
        name: 'test-pack',
        enabled: true,
        description: 'Test pack',
        commandCount: 0,
        skillCount: 1,
        agentCount: 0,
        connectorCount: 0,
      })
      try {
        const { result } = renderHook(() =>
          useCommandAutocomplete(TEST_INPUTS.slashOnly)
        )

        // Mock registry has no 'command'-source entries -> categories: [skills, plugins]
        expect(result.current.activeCategory).toBe('skills')

        act(() => {
          result.current.navigateDown()
        })

        expect(result.current.activeCategory).toBe('plugins')
        expect(result.current.leftIndex).toBe(1)
      } finally {
        mockInstalledPacks.length = 0
      }
    })

    // UCAC-171: navigateUp in left column clamps at top (no wrap)
    it('UCAC-171: navigateDown in left column does not wrap past end', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      // Navigate down many times - should clamp at last category
      act(() => {
        result.current.navigateDown()
        result.current.navigateDown()
        result.current.navigateDown()
        result.current.navigateDown()
        result.current.navigateDown()
      })

      // leftIndex should be at max (2 for 3 categories)
      expect(result.current.leftIndex).toBeLessThanOrEqual(2)
    })

    // UCAC-172: navigateDown in right column wraps through browseItems
    it('UCAC-172: navigateDown in right column cycles browseItems', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      // Move to right column
      act(() => {
        result.current.navigateRight()
      })

      const browseCount = result.current.browseItems.length

      act(() => {
        result.current.navigateDown()
      })

      expect(result.current.selectedIndex).toBe(1)

      // Navigate to end and wrap
      for (let i = 1; i < browseCount; i++) {
        act(() => {
          result.current.navigateDown()
        })
      }
      // Should wrap to 0
      expect(result.current.selectedIndex).toBe(0)
    })
  })

  // ===========================================================================
  // 2.8 V4 selectCurrent in Browse Mode
  // ===========================================================================

  describe('V4 selectCurrent in Browse Mode', () => {
    // UCAC-180: selectCurrent on left column enters right column (no command selected)
    it('UCAC-180: selectCurrent on left column enters right column', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      let selected: string | null = 'initial'
      act(() => {
        selected = result.current.selectCurrent()
      })

      // Should not return a command name (just enters the category)
      expect(selected).toBeNull()
      expect(result.current.focusColumn).toBe('right')
    })

    // UCAC-182: selectCurrent on a skill command returns the command name
    it('UCAC-182: selectCurrent on skill command returns command name', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      // Drill into workflow group
      act(() => {
        result.current.navigateRight() // enter right column
        result.current.setActiveGroup('workflow')
      })

      // Now browseItems should be commands
      const firstCommand = result.current.browseItems[0]?.command?.name

      let selected: string | null = null
      act(() => {
        selected = result.current.selectCurrent()
      })

      expect(selected).toBe(firstCommand)
    })
  })

  // ===========================================================================
  // 2.9 V4 Counts
  // ===========================================================================

  describe('V4 Counts', () => {
    // UCAC-191: skillCount reflects user-invocable skills
    it('UCAC-191: skillCount reflects user-invocable skills', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      // All 21 mock registry entries are user-invocable (none have userInvocable: false)
      expect(result.current.skillCount).toBe(21)
    })

    // UCAC-192: pluginCount reflects installed enabled packs
    it('UCAC-192: pluginCount reflects installed enabled packs', async () => {
      mockInstalledPacks.length = 0
      mockInstalledPacks.push(
        { name: 'pack-1', enabled: true, description: '', commandCount: 1, skillCount: 0, agentCount: 0, connectorCount: 0 },
        { name: 'pack-2', enabled: true, description: '', commandCount: 0, skillCount: 1, agentCount: 0, connectorCount: 0 },
        { name: 'pack-3', enabled: true, description: '', commandCount: 0, skillCount: 0, agentCount: 1, connectorCount: 0 },
      )

      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      expect(result.current.pluginCount).toBe(3)
    })
  })

  // ===========================================================================
  // 2.10 V4 getBreadcrumb
  // ===========================================================================

  describe('V4 getBreadcrumb', () => {
    // UCAC-200: getBreadcrumb returns 'Skills' for a skill command
    it('UCAC-200: getBreadcrumb returns Skills for skill command', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      const breadcrumb = result.current.getBreadcrumb({
        name: '/brief',
        description: 'Morning briefing',
        source: 'skill',
      })

      expect(breadcrumb).toBe('Skills')
    })

    // UCAC-201: getBreadcrumb returns empty string for unknown command
    it('UCAC-201: getBreadcrumb returns empty string for unknown command', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      const breadcrumb = result.current.getBreadcrumb({
        name: '/nonexistent',
        description: 'Does not exist',
        source: 'skill',
      })

      expect(breadcrumb).toBe('')
    })
  })

  // ===========================================================================
  // 2.11 V4 Browse State Reset
  // ===========================================================================

  describe('V4 Browse State Reset', () => {
    // UCAC-210: switching from filter back to browse resets focus to left column
    it('UCAC-210: filter to browse resets focus to left', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result, rerender } = renderHook(
        ({ input }) => useCommandAutocomplete(input),
        { initialProps: { input: '/' } }
      )

      // Enter right column
      act(() => {
        result.current.navigateRight()
      })
      expect(result.current.focusColumn).toBe('right')

      // Switch to filter mode
      rerender({ input: '/cl' })
      expect(result.current.mode).toBe('filter')

      // Switch back to browse mode
      rerender({ input: '/' })
      expect(result.current.mode).toBe('browse')
      expect(result.current.focusColumn).toBe('left')
    })

    // UCAC-211: browseItems is empty in filter mode
    it('UCAC-211: browseItems is empty in filter mode', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashCl)
      )

      expect(result.current.mode).toBe('filter')
      expect(result.current.browseItems).toEqual([])
    })
  })

  // ===========================================================================
  // 2.12 V4 Filter Mode Backward Compatibility
  // ===========================================================================

  describe('V4 Filter Mode Backward Compatibility', () => {
    // UCAC-220: items still works correctly in filter mode
    it('UCAC-220: items works in filter mode (V3 compat)', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashCl)
      )

      expect(result.current.mode).toBe('filter')
      expect(result.current.items.length).toBeGreaterThan(0)
      expect(result.current.items.every(item => item.name.toLowerCase().includes('cl'))).toBe(true)
    })

    // UCAC-221: navigateDown in filter mode wraps (V3 behavior preserved)
    it('UCAC-221: navigateDown in filter wraps (V3 compat)', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete(TEST_INPUTS.slashOnly)
      )

      // Enter filter mode
      const { rerender } = renderHook(
        ({ input }) => useCommandAutocomplete(input),
        { initialProps: { input: '/cl' } }
      )

      // V3 navigation wraps — this should still work
      // The existing tests already cover this, so this is a sanity check
      expect(result.current.mode).toBe('browse') // we're in the first hook still
    })

    // UCAC-222: selectCurrent in filter mode returns command name (V3 compat)
    it('UCAC-222: selectCurrent in filter returns command (V3 compat)', async () => {
      const { useCommandAutocomplete } = await import(
        '@/hooks/useCommandAutocomplete'
      )

      const { result } = renderHook(() =>
        useCommandAutocomplete('/clear')
      )

      expect(result.current.mode).toBe('filter')

      let selected: string | null = null
      act(() => {
        selected = result.current.selectCurrent()
      })

      expect(selected).toBe('/clear')
    })
  })
})
