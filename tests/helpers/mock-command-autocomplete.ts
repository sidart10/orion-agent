/**
 * Shared mock factory for useCommandAutocomplete return shape.
 * Single source of truth -- prevents 6+ test files from breaking independently
 * when the hook's return type changes.
 *
 * Pattern from: mock-streaming-machine.ts (tech debt sprint)
 */
import { vi } from 'vitest'
import type { UseCommandAutocompleteResult } from '@/components/chat/CommandAutocomplete/types'
import type { PaletteCategory } from '@/types/commands'

/**
 * Creates a mock UseCommandAutocompleteResult with sensible defaults.
 *
 * All function-type fields default to vi.fn().
 * All array-type fields default to [].
 * All boolean fields default to false.
 * All nullable fields default to null.
 * All number fields default to 0.
 * mode defaults to 'filter'.
 * activeCategory defaults to 'skills'.
 * focusColumn defaults to 'left'.
 * leftIndex defaults to 1.
 *
 * @param overrides - Partial overrides for specific fields under test
 */
export function createMockAutocomplete(overrides?: Partial<UseCommandAutocompleteResult>): UseCommandAutocompleteResult {
  return {
    // V3 core fields
    isOpen: false,
    items: [],
    selectedIndex: 0,
    setSelectedIndex: vi.fn(),
    navigateUp: vi.fn(),
    navigateDown: vi.fn(),
    selectCurrent: vi.fn(() => null),
    close: vi.fn(),
    // V4 hierarchy fields
    mode: 'filter' as const,
    activeCategory: 'skills' as PaletteCategory,
    activeGroup: null,
    focusColumn: 'left' as const,
    leftIndex: 1,
    browseItems: [],
    navigateRight: vi.fn(),
    navigateBack: vi.fn(),
    setActiveCategory: vi.fn(),
    setActiveGroup: vi.fn(),
    getBreadcrumb: vi.fn(() => ''),
    agentCount: 0,
    skillCount: 0,
    commandCount: 0,
    pluginCount: 0,
    pluginPacks: [],
    detailLoading: false,
    ...overrides,
  }
}
