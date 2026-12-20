/**
 * Tests for the shared mock-command-autocomplete factory.
 * Ensures the factory produces a valid UseCommandAutocompleteResult shape
 * and that overrides work correctly.
 */
import { describe, it, expect, vi } from 'vitest'
import { createMockAutocomplete } from '../../helpers/mock-command-autocomplete'
import type { UseCommandAutocompleteResult } from '@/components/chat/CommandAutocomplete/types'

describe('createMockAutocomplete', () => {
  it('returns a valid UseCommandAutocompleteResult with defaults', () => {
    const result = createMockAutocomplete()

    // V3 core fields
    expect(result.isOpen).toBe(false)
    expect(result.items).toEqual([])
    expect(result.selectedIndex).toBe(0)
    expect(typeof result.setSelectedIndex).toBe('function')
    expect(typeof result.navigateUp).toBe('function')
    expect(typeof result.navigateDown).toBe('function')
    expect(typeof result.selectCurrent).toBe('function')
    expect(typeof result.close).toBe('function')

    // V4 hierarchy fields
    expect(result.mode).toBe('filter')
    expect(result.activeCategory).toBe('skills')
    expect(result.activeGroup).toBeNull()
    expect(result.focusColumn).toBe('left')
    expect(result.leftIndex).toBe(1)
    expect(result.browseItems).toEqual([])
    expect(typeof result.navigateRight).toBe('function')
    expect(typeof result.navigateBack).toBe('function')
    expect(typeof result.setActiveCategory).toBe('function')
    expect(typeof result.setActiveGroup).toBe('function')
    expect(typeof result.getBreadcrumb).toBe('function')
    expect(result.agentCount).toBe(0)
    expect(result.skillCount).toBe(0)
    expect(result.pluginCount).toBe(0)
  })

  it('selectCurrent returns null by default', () => {
    const result = createMockAutocomplete()
    expect(result.selectCurrent()).toBeNull()
  })

  it('getBreadcrumb returns empty string by default', () => {
    const result = createMockAutocomplete()
    expect(result.getBreadcrumb({ name: '/test', description: 'Test', source: 'builtin' })).toBe('')
  })

  it('overrides replace defaults', () => {
    const result = createMockAutocomplete({
      isOpen: true,
      mode: 'filter',
      selectedIndex: 3,
      agentCount: 5,
      skillCount: 42,
    })

    expect(result.isOpen).toBe(true)
    expect(result.mode).toBe('filter')
    expect(result.selectedIndex).toBe(3)
    expect(result.agentCount).toBe(5)
    expect(result.skillCount).toBe(42)
    // Non-overridden fields keep defaults
    expect(result.activeCategory).toBe('skills')
    expect(result.pluginCount).toBe(0)
  })

  it('function overrides replace default vi.fn()', () => {
    const customNavigateUp = vi.fn()
    const customClose = vi.fn()
    const result = createMockAutocomplete({
      navigateUp: customNavigateUp,
      close: customClose,
    })

    expect(result.navigateUp).toBe(customNavigateUp)
    expect(result.close).toBe(customClose)
  })

  it('satisfies UseCommandAutocompleteResult type', () => {
    // Type assertion -- will fail at compile time if shape is wrong
    const result: UseCommandAutocompleteResult = createMockAutocomplete()
    expect(result).toBeDefined()
  })
})
