/**
 * ChatInput V4 Palette Wiring Tests
 * Phase 4-5: Wire V4 palette props into ChatInput
 *
 * TDD Phase: RED - Tests written FIRST, expected to FAIL until implementation.
 *
 * Tests for:
 * - V4 props passed from hook → CommandAutocomplete (mode, activeCategory, etc.)
 * - ArrowRight keyboard handling in browse mode (cursor-position-guarded)
 * - ArrowLeft keyboard handling in browse mode (cursor-position-guarded)
 * - selectCurrent returning null does NOT insert text or close palette
 * - Normal ArrowRight/Left still works for text cursor when not at boundary
 *
 * Test ID Convention: CIV4-{SEQ} (ChatInput V4 wiring)
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ChatInput } from '@/components/chat/ChatInput'
import type { UseCommandAutocompleteResult } from '@/components/chat/CommandAutocomplete/types'
import type { PaletteBrowseItem } from '@/components/chat/CommandAutocomplete/types'
import { mockCommands } from '../../../fixtures/commands'
import { createMockAutocomplete } from '../../../helpers/mock-command-autocomplete'

// =============================================================================
// Mocks
// =============================================================================

const mockBrowseItems: PaletteBrowseItem[] = [
  { type: 'group', id: 'workflow', label: 'Workflow', description: '5 skills' },
  { type: 'group', id: 'media', label: 'Media', description: '3 skills' },
  { type: 'group', id: 'research', label: 'Research', description: '2 skills' },
]

// V4 browse overrides (extends factory defaults)
const v4BrowseOverrides: Partial<UseCommandAutocompleteResult> = {
  mode: 'browse',
  browseItems: mockBrowseItems,
  getBreadcrumb: vi.fn(() => 'Skills > Workflow'),
  agentCount: 5,
  skillCount: 42,
  pluginCount: 3,
}

// V4 filter overrides (extends factory defaults)
const v4FilterOverrides: Partial<UseCommandAutocompleteResult> = {
  mode: 'filter',
  getBreadcrumb: vi.fn(() => 'Skills > Workflow'),
  agentCount: 5,
  skillCount: 42,
  pluginCount: 3,
}

let mockHookReturn = createMockAutocomplete(v4BrowseOverrides)

// Track if items was explicitly set
let itemsExplicitlySet = false

vi.mock('@/hooks/useCommandAutocomplete', () => ({
  useCommandAutocomplete: vi.fn((inputValue: string, _hasChipSelected?: boolean) => {
    const shouldBeOpen = inputValue.trim().startsWith('/')
    const closeCalled = (mockHookReturn.close as unknown as ReturnType<typeof vi.fn>).mock?.calls?.length > 0
    const items = itemsExplicitlySet ? mockHookReturn.items : (shouldBeOpen ? mockCommands : [])
    return {
      ...mockHookReturn,
      isOpen: shouldBeOpen && !closeCalled,
      items,
    }
  }),
}))

vi.mock('@/stores/commandStore', () => ({
  useCommandStore: vi.fn(() => ({
    commands: mockCommands,
    loadCommands: vi.fn(),
  })),
}))

function resetMockHookReturn() {
  itemsExplicitlySet = false
  mockHookReturn = createMockAutocomplete(v4BrowseOverrides)
}

function setMockHookReturn(partial: Partial<UseCommandAutocompleteResult>) {
  if ('items' in partial) {
    itemsExplicitlySet = true
  }
  mockHookReturn = createMockAutocomplete({ ...mockHookReturn, ...partial })
}

// =============================================================================
// Test Suite
// =============================================================================

describe('ChatInput V4 Palette Wiring (Phase 4-5)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetMockHookReturn()
  })

  // ===========================================================================
  // CIV4-001 to CIV4-009: V4 props are forwarded to CommandAutocomplete
  // ===========================================================================
  describe('V4 props forwarded to CommandAutocomplete', () => {
    it('CIV4-001: mode prop is passed to CommandAutocomplete in browse mode', async () => {
      const user = userEvent.setup()
      setMockHookReturn({
        items: mockCommands,
        mode: 'browse',
        browseItems: mockBrowseItems,
        activeCategory: 'skills',
      })

      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/')

      // In browse mode with V4 props, PaletteContainer should render
      // with a data-testid or the two-column layout should appear
      await waitFor(() => {
        // Browse mode renders PaletteCategoryColumn which has category buttons
        // Check that the V4 two-column layout appears (not V3)
        const container = screen.getByTestId('palette-container')
        expect(container).toBeInTheDocument()
        expect(container).toHaveAttribute('data-mode', 'browse')
      })
    })

    it('CIV4-002: mode prop is passed in filter mode', async () => {
      const user = userEvent.setup()
      setMockHookReturn({
        items: mockCommands,
        mode: 'filter',
        browseItems: [],
        activeCategory: 'skills',
      })

      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/cl')

      await waitFor(() => {
        const container = screen.getByTestId('palette-container')
        expect(container).toBeInTheDocument()
        expect(container).toHaveAttribute('data-mode', 'filter')
      })
    })

    it('CIV4-003: skill/plugin category counts render (agents is not a slash category in v3)', async () => {
      const user = userEvent.setup()
      setMockHookReturn({
        items: mockCommands,
        mode: 'browse',
        browseItems: mockBrowseItems,
        activeCategory: 'skills',
        agentCount: 5,
        skillCount: 42,
        pluginCount: 3,
      })

      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/')

      // The category column shows per-category counts as "(n)". v3 dropped the
      // Agents category from the slash palette (agents are picked via the
      // AgentPrefixPill), so agentCount is forwarded but not rendered here.
      await waitFor(() => {
        const categoryColumn = screen.getByTestId('palette-category-column')
        expect(categoryColumn.textContent).toContain('(42)') // Skills
        expect(categoryColumn.textContent).toContain('(3)') // Plugins
        expect(categoryColumn.textContent).not.toContain('(5)') // Agents — not a slash category
      })
    })
  })

  // ===========================================================================
  // CIV4-010 to CIV4-019: ArrowRight keyboard handling (browse mode)
  // ===========================================================================
  describe('ArrowRight keyboard handling in browse mode', () => {
    it('CIV4-010: ArrowRight calls navigateRight when at end of input in browse mode', async () => {
      const user = userEvent.setup()
      const navigateRight = vi.fn()
      setMockHookReturn({
        items: mockCommands,
        mode: 'browse',
        browseItems: mockBrowseItems,
        activeCategory: 'skills',
        navigateRight,
      })

      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/')

      await waitFor(() => {
        expect(screen.getByTestId('palette-container')).toBeInTheDocument()
      })

      // Cursor is at end of input (after '/')
      await user.keyboard('{ArrowRight}')

      expect(navigateRight).toHaveBeenCalledTimes(1)
    })

    it('CIV4-011: ArrowRight always calls navigateRight in browse mode (Tiptap)', async () => {
      const user = userEvent.setup()
      const navigateRight = vi.fn()
      setMockHookReturn({
        items: mockCommands,
        mode: 'browse',
        browseItems: mockBrowseItems,
        activeCategory: 'skills',
        navigateRight,
      })

      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/abc')

      await waitFor(() => {
        expect(screen.getByTestId('palette-container')).toBeInTheDocument()
      })

      await user.keyboard('{ArrowRight}')

      // With Tiptap, ArrowRight always navigates in browse mode (no cursor position guard)
      expect(navigateRight).toHaveBeenCalledTimes(1)
    })

    it('CIV4-012: ArrowRight does NOT call navigateRight in filter mode', async () => {
      const user = userEvent.setup()
      const navigateRight = vi.fn()
      setMockHookReturn({
        items: mockCommands,
        mode: 'filter',
        browseItems: [],
        navigateRight,
      })

      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/cl')

      await waitFor(() => {
        expect(screen.getByTestId('palette-container')).toBeInTheDocument()
      })

      await user.keyboard('{ArrowRight}')

      // Filter mode — ArrowRight should not be intercepted
      expect(navigateRight).not.toHaveBeenCalled()
    })

    it('CIV4-013: ArrowRight does NOT call navigateRight when palette is closed', async () => {
      const user = userEvent.setup()
      const navigateRight = vi.fn()
      setMockHookReturn({
        mode: 'browse',
        navigateRight,
      })

      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, 'hello')

      // Palette not open (no slash prefix)
      await user.keyboard('{ArrowRight}')

      expect(navigateRight).not.toHaveBeenCalled()
    })
  })

  // ===========================================================================
  // CIV4-020 to CIV4-029: ArrowLeft keyboard handling (browse mode)
  // ===========================================================================
  describe('ArrowLeft keyboard handling in browse mode', () => {
    it('CIV4-020: ArrowLeft calls navigateBack in browse mode (Tiptap)', async () => {
      const user = userEvent.setup()
      const navigateBack = vi.fn()
      setMockHookReturn({
        items: mockCommands,
        mode: 'browse',
        browseItems: mockBrowseItems,
        activeCategory: 'skills',
        navigateBack,
      })

      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/')

      await waitFor(() => {
        expect(screen.getByTestId('palette-container')).toBeInTheDocument()
      })

      await user.keyboard('{ArrowLeft}')

      // With Tiptap, ArrowLeft always navigates in browse mode (no cursor position guard)
      expect(navigateBack).toHaveBeenCalledTimes(1)
    })

    it('CIV4-021: ArrowLeft always calls navigateBack in browse mode (Tiptap)', async () => {
      const user = userEvent.setup()
      const navigateBack = vi.fn()
      setMockHookReturn({
        items: mockCommands,
        mode: 'browse',
        browseItems: mockBrowseItems,
        activeCategory: 'skills',
        navigateBack,
      })

      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/abc')

      await waitFor(() => {
        expect(screen.getByTestId('palette-container')).toBeInTheDocument()
      })

      await user.keyboard('{ArrowLeft}')

      // With Tiptap, ArrowLeft always navigates in browse mode
      expect(navigateBack).toHaveBeenCalledTimes(1)
    })

    it('CIV4-022: ArrowLeft does NOT call navigateBack in filter mode', async () => {
      const user = userEvent.setup()
      const navigateBack = vi.fn()
      setMockHookReturn({
        items: mockCommands,
        mode: 'filter',
        browseItems: [],
        navigateBack,
      })

      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/cl')

      await waitFor(() => {
        expect(screen.getByTestId('palette-container')).toBeInTheDocument()
      })

      await user.keyboard('{ArrowLeft}')

      // Filter mode — ArrowLeft should not be intercepted
      expect(navigateBack).not.toHaveBeenCalled()
    })
  })

  // ===========================================================================
  // CIV4-030 to CIV4-039: selectCurrent returning null behavior
  // ===========================================================================
  describe('selectCurrent returning null (group/category navigation)', () => {
    it('CIV4-030: Enter on group item (selectCurrent returns null) does not insert text', async () => {
      const user = userEvent.setup()
      const selectCurrent = vi.fn(() => null)
      setMockHookReturn({
        items: mockCommands,
        mode: 'browse',
        browseItems: mockBrowseItems,
        activeCategory: 'skills',
        focusColumn: 'right' as const,
        selectCurrent,
      })

      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/')

      await waitFor(() => {
        expect(screen.getByTestId('palette-container')).toBeInTheDocument()
      })

      // Press Enter — selectCurrent returns null (user is on a group, not a command)
      await user.keyboard('{Enter}')

      expect(selectCurrent).toHaveBeenCalledTimes(1)
      // No chip inserted (selectCurrent returned null) — text still has '/'
      expect(input).toHaveTextContent('/')
    })

    it('CIV4-031: Enter on group item does NOT close the palette', async () => {
      const user = userEvent.setup()
      const close = vi.fn()
      const selectCurrent = vi.fn(() => null)
      setMockHookReturn({
        items: mockCommands,
        mode: 'browse',
        browseItems: mockBrowseItems,
        activeCategory: 'skills',
        focusColumn: 'right' as const,
        selectCurrent,
        close,
      })

      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/')

      await waitFor(() => {
        expect(screen.getByTestId('palette-container')).toBeInTheDocument()
      })

      await user.keyboard('{Enter}')

      // close() should NOT have been called — selectCurrent returned null
      expect(close).not.toHaveBeenCalled()
    })

    it('CIV4-032: Enter on a command item (selectCurrent returns name) inserts text', async () => {
      const user = userEvent.setup()
      const selectCurrent = vi.fn(() => '/generate-image')
      setMockHookReturn({
        items: mockCommands,
        mode: 'browse',
        browseItems: [
          { type: 'command', id: 'generate-image', label: '/generate-image', description: 'Generate an image', command: { name: '/generate-image', description: 'Generate an image', source: 'skill' } },
        ],
        activeCategory: 'skills',
        activeGroup: 'media',
        focusColumn: 'right' as const,
        selectCurrent,
      })

      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/')

      await waitFor(() => {
        expect(screen.getByTestId('palette-container')).toBeInTheDocument()
      })

      await user.keyboard('{Enter}')

      expect(selectCurrent).toHaveBeenCalledTimes(1)
      // Chip should appear
      await waitFor(() => {
        expect(screen.getByTestId('command-chip')).toHaveTextContent('generate-image')
      })
    })
  })

  // ===========================================================================
  // CIV4-040 to CIV4-049: Positioning change
  // ===========================================================================
  describe('Palette positioning', () => {
    it('CIV4-040: V4 palette renders as a fixed overlay above the composer', async () => {
      const user = userEvent.setup()
      setMockHookReturn({
        items: mockCommands,
        mode: 'browse',
        browseItems: mockBrowseItems,
        activeCategory: 'skills',
      })

      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/')

      await waitFor(() => {
        const container = screen.getByTestId('palette-container')
        expect(container).toBeInTheDocument()
        expect(container).toHaveClass('fixed', 'z-50')
        expect(container).not.toHaveClass('top-full', 'mt-1')
        expect(container.style.position).toBe('fixed')
        expect(container.style.transform).toBe('translateY(-100%)')
      })

      // The V4 palette container manages its own max-width; ChatInput only
      // owns the measured viewport anchor. This prevents the launchpad slash
      // menu from being clipped by MessageArea or flipping down over the board.
    })
  })

  // ===========================================================================
  // CIV4-050 to CIV4-059: Normal arrow key behavior preserved
  // ===========================================================================
  describe('Normal text cursor movement preserved', () => {
    it('CIV4-050: ArrowRight works normally when palette is closed', async () => {
      const user = userEvent.setup()
      const navigateRight = vi.fn()
      setMockHookReturn({
        mode: 'browse',
        navigateRight,
      })

      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, 'hello')

      await user.keyboard('{ArrowRight}')

      // Palette not open, so navigateRight should not be called
      expect(navigateRight).not.toHaveBeenCalled()
    })

    it('CIV4-051: ArrowLeft works normally when palette is closed', async () => {
      const user = userEvent.setup()
      const navigateBack = vi.fn()
      setMockHookReturn({
        mode: 'browse',
        navigateBack,
      })

      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' }) as HTMLTextAreaElement
      await user.type(input, 'hello')

      await user.keyboard('{ArrowLeft}')

      expect(navigateBack).not.toHaveBeenCalled()
    })

    it('CIV4-052: Up/Down arrows still call navigateUp/Down in browse mode', async () => {
      const user = userEvent.setup()
      const navigateDown = vi.fn()
      const navigateUp = vi.fn()
      setMockHookReturn({
        items: mockCommands,
        mode: 'browse',
        browseItems: mockBrowseItems,
        activeCategory: 'skills',
        navigateDown,
        navigateUp,
      })

      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/')

      await waitFor(() => {
        expect(screen.getByTestId('palette-container')).toBeInTheDocument()
      })

      await user.keyboard('{ArrowDown}')
      expect(navigateDown).toHaveBeenCalledTimes(1)

      await user.keyboard('{ArrowUp}')
      expect(navigateUp).toHaveBeenCalledTimes(1)
    })
  })
})
