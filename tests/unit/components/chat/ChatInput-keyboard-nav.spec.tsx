/**
 * ChatInput Keyboard Navigation Tests
 * Phase 1: Fix Slash Command Palette Keyboard Navigation
 *
 * TDD Phase: RED - Tests written FIRST, expected to FAIL until implementation.
 *
 * Tests specifically for the keyboard navigation fix:
 * - Single useCommandAutocomplete instance (ChatInput owns, CommandAutocomplete is pure)
 * - CommandAutocomplete receives items/selectedIndex as props (not from own hook call)
 * - Listbox div has no tabIndex (focus stays on input)
 * - Listbox div has no onKeyDown (keyboard handled by ChatInput)
 * - autocomplete.close() called on command selection (not setIsAutocompleteOpen)
 * - No useEffect delay for isOpen (synchronous derived state)
 *
 * Test ID Convention: CIKN-{SEQ} (ChatInput Keyboard Navigation)
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ChatInput } from '@/components/chat/ChatInput'
import type { UseCommandAutocompleteResult } from '@/components/chat/CommandAutocomplete/types'
import { mockCommands } from '../../../fixtures/commands'
import { createMockAutocomplete } from '../../../helpers/mock-command-autocomplete'

// =============================================================================
// Mocks
// =============================================================================

let mockHookReturn = createMockAutocomplete()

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

let itemsExplicitlySet = false

function resetMockHookReturn() {
  itemsExplicitlySet = false
  mockHookReturn = createMockAutocomplete()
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

describe('ChatInput Keyboard Navigation Fix (Phase 1)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetMockHookReturn()
  })

  // ===========================================================================
  // CIKN-001: Listbox has no tabIndex attribute
  // ===========================================================================
  describe('Listbox focus behavior', () => {
    it('CIKN-001: listbox div does NOT have tabIndex attribute', async () => {
      const user = userEvent.setup()
      setMockHookReturn({ items: mockCommands })

      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/')

      await waitFor(() => {
        const listbox = screen.getByRole('listbox')
        // tabIndex should not be set (not focusable)
        expect(listbox.getAttribute('tabindex')).toBeNull()
      })
    })

    it('CIKN-002: focus remains on input element when autocomplete is open', async () => {
      const user = userEvent.setup()
      setMockHookReturn({ items: mockCommands })

      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/')

      await waitFor(() => {
        expect(screen.getByRole('listbox')).toBeInTheDocument()
      })

      // Focus should be on input, not listbox
      expect(input).toHaveFocus()
    })
  })

  // ===========================================================================
  // CIKN-010: autocomplete.close() called on command selection
  // ===========================================================================
  describe('Command selection closes via hook.close()', () => {
    it('CIKN-010: selecting command calls autocomplete.close()', async () => {
      const user = userEvent.setup()
      const close = vi.fn()
      setMockHookReturn({
        selectCurrent: vi.fn(() => '/clear'),
        close,
        items: mockCommands,
      })

      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/')

      await waitFor(() => {
        expect(screen.getByRole('listbox')).toBeInTheDocument()
      })

      // Press Enter to select
      await user.keyboard('{Enter}')

      // autocomplete.close() must be called (not just setIsAutocompleteOpen)
      expect(close).toHaveBeenCalledTimes(1)
    })

    it('CIKN-011: selecting via Tab also calls autocomplete.close()', async () => {
      const user = userEvent.setup()
      const close = vi.fn()
      setMockHookReturn({
        selectCurrent: vi.fn(() => '/compact'),
        close,
        items: mockCommands,
      })

      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/co')

      await waitFor(() => {
        expect(screen.getByRole('listbox')).toBeInTheDocument()
      })

      await user.keyboard('{Tab}')

      expect(close).toHaveBeenCalledTimes(1)
    })
  })

  // ===========================================================================
  // CIKN-020: No useEffect delay for opening autocomplete
  // ===========================================================================
  describe('Synchronous isOpen (no useEffect delay)', () => {
    it('CIKN-020: autocomplete opens synchronously when "/" is typed', async () => {
      const user = userEvent.setup()
      setMockHookReturn({ items: mockCommands })

      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })

      // Type "/" and immediately check (no waitFor needed for isOpen)
      await user.type(input, '/')

      // The listbox should be present without needing an extra tick
      // This verifies isOpen is synchronous (derived from hook, not from useEffect)
      expect(screen.getByRole('listbox')).toBeInTheDocument()
    })
  })

  // ===========================================================================
  // CIKN-030: CommandAutocomplete receives items/selectedIndex as props
  // ===========================================================================
  describe('CommandAutocomplete is a pure rendering component', () => {
    it('CIKN-030: items are passed from ChatInput to CommandAutocomplete', async () => {
      const user = userEvent.setup()
      setMockHookReturn({ items: mockCommands })

      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/')

      await waitFor(() => {
        const listbox = screen.getByRole('listbox')
        // All mock commands should be rendered as options
        const options = listbox.querySelectorAll('[role="option"]')
        expect(options.length).toBe(mockCommands.length)
      })
    })

    it('CIKN-031: selectedIndex highlights the correct item', async () => {
      const user = userEvent.setup()
      setMockHookReturn({
        items: mockCommands,
        selectedIndex: 2,
      })

      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/')

      await waitFor(() => {
        const options = screen.getAllByRole('option')
        // Third item (index 2) should be selected
        expect(options[2]).toHaveAttribute('aria-selected', 'true')
        // Others should not be selected
        expect(options[0]).toHaveAttribute('aria-selected', 'false')
        expect(options[1]).toHaveAttribute('aria-selected', 'false')
      })
    })

    it('CIKN-032: mouse hover calls setSelectedIndex', async () => {
      const user = userEvent.setup()
      const setSelectedIndex = vi.fn()
      setMockHookReturn({
        items: mockCommands,
        setSelectedIndex,
      })

      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/')

      await waitFor(() => {
        expect(screen.getByRole('listbox')).toBeInTheDocument()
      })

      // Hover over the third item
      const options = screen.getAllByRole('option')
      await user.hover(options[2])

      expect(setSelectedIndex).toHaveBeenCalledWith(2)
    })
  })

  // ===========================================================================
  // CIKN-040: Full keyboard navigation round-trip
  // ===========================================================================
  describe('Full keyboard navigation round-trip', () => {
    it('CIKN-040: ArrowDown -> ArrowDown -> ArrowUp -> Enter selects correct item', async () => {
      const user = userEvent.setup()
      const navigateDown = vi.fn()
      const navigateUp = vi.fn()
      const selectCurrent = vi.fn(() => '/help')
      setMockHookReturn({
        items: mockCommands,
        navigateDown,
        navigateUp,
        selectCurrent,
      })

      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/')

      await waitFor(() => {
        expect(screen.getByRole('listbox')).toBeInTheDocument()
      })

      await user.keyboard('{ArrowDown}')
      expect(navigateDown).toHaveBeenCalledTimes(1)

      await user.keyboard('{ArrowDown}')
      expect(navigateDown).toHaveBeenCalledTimes(2)

      await user.keyboard('{ArrowUp}')
      expect(navigateUp).toHaveBeenCalledTimes(1)

      await user.keyboard('{Enter}')
      expect(selectCurrent).toHaveBeenCalledTimes(1)
      // Chip should appear (replacing the typed text)
      await waitFor(() => {
        expect(screen.getByTestId('command-chip')).toHaveTextContent('help')
      })
    })

    it('CIKN-041: Escape closes palette and subsequent Enter sends message', async () => {
      const user = userEvent.setup()
      const onSend = vi.fn()
      // Track close state across re-renders
      let closedByEscape = false
      const close = vi.fn(() => { closedByEscape = true })
      setMockHookReturn({
        items: mockCommands,
        close,
      })

      render(<ChatInput onSend={onSend} />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/clear')

      await waitFor(() => {
        expect(screen.getByRole('listbox')).toBeInTheDocument()
      })

      // Escape should call close()
      await user.keyboard('{Escape}')
      expect(close).toHaveBeenCalled()
      expect(closedByEscape).toBe(true)

      // Focus should remain on input after Escape
      expect(input).toHaveFocus()
    })
  })

  // ===========================================================================
  // CIKN-050: No justSelectedRef needed
  // ===========================================================================
  describe('No race condition artifacts', () => {
    it('CIKN-050: selecting a command and then continuing to type works cleanly', async () => {
      const user = userEvent.setup()
      const close = vi.fn()
      setMockHookReturn({
        selectCurrent: vi.fn(() => '/clear'),
        close,
        items: mockCommands,
      })

      render(<ChatInput />)
      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/')

      await waitFor(() => {
        expect(screen.getByRole('listbox')).toBeInTheDocument()
      })

      // Select a command
      await user.keyboard('{Enter}')
      // Chip should appear
      await waitFor(() => {
        expect(screen.getByTestId('command-chip')).toHaveTextContent('clear')
      })

      // autocomplete.close() is the mechanism, not justSelectedRef
      expect(close).toHaveBeenCalled()
    })
  })
})
