/**
 * ChatInput Autocomplete Integration Tests
 * Epic A5: Slash Commands - ChatInput Integration
 *
 * Updated for Tiptap contenteditable editor (ChatInputEditor).
 * Key differences from textarea:
 * - findByRole('textbox') instead of getByRole (async Tiptap init)
 * - toHaveTextContent() instead of toHaveValue() (contenteditable has no .value)
 * - Command selection inserts a chip (getByTestId('command-chip'))
 * - No selectionStart on contenteditable
 *
 * Test ID Convention: CIUA-{SEQ} (ChatInput Autocomplete)
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ChatInput } from '@/components/chat/ChatInput'
import type { UseCommandAutocompleteResult } from '@/components/chat/CommandAutocomplete/types'
import {
  mockCommands,
} from '../../../fixtures/commands'
import { createMockAutocomplete } from '../../../helpers/mock-command-autocomplete'

// =============================================================================
// Mocks
// =============================================================================

let mockHookReturn = createMockAutocomplete()

vi.mock('@/hooks/useCommandAutocomplete', () => ({
  useCommandAutocomplete: vi.fn((inputValue: string, _hasChipSelected?: boolean) => {
    // Dynamically compute isOpen based on input
    const shouldBeOpen = inputValue.trim().startsWith('/')
    // Use mockHookReturn.items if explicitly set by test, otherwise use default behavior
    const items = itemsExplicitlySet ? mockHookReturn.items : (shouldBeOpen ? mockCommands : [])
    return {
      ...mockHookReturn,
      isOpen: shouldBeOpen && !(mockHookReturn.close as unknown as ReturnType<typeof vi.fn>).mock?.calls?.length,
      items,
    }
  }),
}))

// Mock the commandStore
vi.mock('@/stores/commandStore', () => ({
  useCommandStore: vi.fn(() => ({
    commands: mockCommands,
    loadCommands: vi.fn(),
  })),
}))

// Track if items was explicitly set
let itemsExplicitlySet = false

// Helper to reset mock return value
function resetMockHookReturn() {
  itemsExplicitlySet = false
  mockHookReturn = createMockAutocomplete()
}

// Helper to set specific mock values
function setMockHookReturn(partial: Partial<UseCommandAutocompleteResult>) {
  if ('items' in partial) {
    itemsExplicitlySet = true
  }
  mockHookReturn = createMockAutocomplete({ ...mockHookReturn, ...partial })
}

// =============================================================================
// Test Suite
// =============================================================================

describe('ChatInput Autocomplete Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetMockHookReturn()
  })

  // ===========================================================================
  // UI-1: Component Rendering
  // ===========================================================================

  describe('UI-1: Should render CommandAutocomplete component', () => {
    // CIUA-001: CommandAutocomplete is rendered as child of ChatInput
    it('CIUA-001: renders CommandAutocomplete component within ChatInput', async () => {
      const user = userEvent.setup()
      render(<ChatInput />)

      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/')

      // Should render a listbox (CommandAutocomplete's role)
      await waitFor(() => {
        expect(screen.getByRole('listbox')).toBeInTheDocument()
      })
    })

    // CIUA-002: CommandAutocomplete is positioned relative to input container
    it('CIUA-002: CommandAutocomplete container has relative positioning parent', async () => {
      const user = userEvent.setup()
      render(<ChatInput />)

      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/')

      await waitFor(() => {
        const autocomplete = screen.getByRole('listbox')
        // The parent container should have relative positioning for absolute child
        const parent = autocomplete.parentElement
        expect(parent).toHaveClass(/relative/i)
      })
    })
  })

  // ===========================================================================
  // UI-2: Show autocomplete when input starts with '/'
  // ===========================================================================

  describe('UI-2: Should show autocomplete when input starts with "/"', () => {
    // CIUA-010: Typing '/' opens autocomplete
    it('CIUA-010: typing "/" shows autocomplete dropdown', async () => {
      const user = userEvent.setup()
      render(<ChatInput />)

      const input = await screen.findByRole('textbox', { name: 'Chat input' })

      // Initially no listbox
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument()

      await user.type(input, '/')

      // After typing '/', listbox should appear
      await waitFor(() => {
        expect(screen.getByRole('listbox')).toBeInTheDocument()
      })
    })

    // CIUA-011: Typing '/c' keeps autocomplete open
    it('CIUA-011: typing "/c" keeps autocomplete open with filtered results', async () => {
      const user = userEvent.setup()
      render(<ChatInput />)

      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/c')

      await waitFor(() => {
        const listbox = screen.getByRole('listbox')
        expect(listbox).toBeInTheDocument()
      })
    })

    // CIUA-012: Pasting '/' opens autocomplete
    it('CIUA-012: pasting "/" opens autocomplete', async () => {
      const user = userEvent.setup()
      render(<ChatInput />)

      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      input.focus()

      // Simulate paste
      await user.paste('/')

      await waitFor(() => {
        expect(screen.getByRole('listbox')).toBeInTheDocument()
      })
    })
  })

  // ===========================================================================
  // UI-3: Hide autocomplete when input doesn't start with '/'
  // ===========================================================================

  describe('UI-3: Should hide autocomplete when input doesn\'t start with "/"', () => {
    // CIUA-020: Regular text does not show autocomplete
    it('CIUA-020: typing regular text does not show autocomplete', async () => {
      const user = userEvent.setup()
      render(<ChatInput />)

      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, 'hello world')

      // Should not show listbox
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    })

    // CIUA-021: Clearing '/' hides autocomplete
    it('CIUA-021: clearing "/" hides autocomplete', async () => {
      const user = userEvent.setup()
      render(<ChatInput />)

      const input = await screen.findByRole('textbox', { name: 'Chat input' })

      // Type slash to open
      await user.type(input, '/')
      await waitFor(() => {
        expect(screen.getByRole('listbox')).toBeInTheDocument()
      })

      // Clear input via select-all (editor keymap) + Backspace. Avoids
      // user.tripleClick, which needs Selection.modify (absent in jsdom).
      await user.keyboard('{Control>}a{/Control}{Backspace}')
      expect(input).toHaveTextContent(/^$/)

      await waitFor(() => {
        expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
      })
    })

    // CIUA-022: Slash in middle of text does not trigger autocomplete
    it('CIUA-022: slash in middle of text does not trigger autocomplete', async () => {
      const user = userEvent.setup()
      render(<ChatInput />)

      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, 'hello / world')

      // Should not show listbox (slash is not at start)
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    })
  })

  // ===========================================================================
  // UI-4: Call onSelect callback when command is selected
  // ===========================================================================

  describe('UI-4: Should call onSelect callback when command is selected', () => {
    // CIUA-030: Selecting command inserts chip
    it('CIUA-030: selecting a command inserts a chip into the editor', async () => {
      const user = userEvent.setup()
      setMockHookReturn({
        selectCurrent: vi.fn(() => '/clear'),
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

      // Chip should appear inside the editor
      await waitFor(() => {
        expect(screen.getByTestId('command-chip')).toBeInTheDocument()
        expect(screen.getByTestId('command-chip')).toHaveTextContent('clear')
      })
    })
  })

  // ===========================================================================
  // UI-5: Update input value with selected command
  // ===========================================================================

  describe('UI-5: Should update input with selected command chip', () => {
    // CIUA-040: Selected command replaces partial input with chip
    it('CIUA-040: selected command replaces partial input with chip', async () => {
      const user = userEvent.setup()
      setMockHookReturn({
        selectCurrent: vi.fn(() => '/clear'),
        items: mockCommands,
      })

      render(<ChatInput />)

      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/cl')

      await waitFor(() => {
        expect(screen.getByRole('listbox')).toBeInTheDocument()
      })

      // Press Tab to select
      await user.keyboard('{Tab}')

      // Chip should appear (replacing the /cl text)
      await waitFor(() => {
        expect(screen.getByTestId('command-chip')).toBeInTheDocument()
        expect(screen.getByTestId('command-chip')).toHaveTextContent('clear')
      })
    })

    // CIUA-042: Adds space after command for argument commands
    it('CIUA-042: chip appears for argument commands too', async () => {
      const user = userEvent.setup()
      setMockHookReturn({
        selectCurrent: vi.fn(() => '/model'),
        items: mockCommands,
      })

      render(<ChatInput />)

      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/mo')

      await waitFor(() => {
        expect(screen.getByRole('listbox')).toBeInTheDocument()
      })

      await user.keyboard('{Enter}')

      // Chip should appear
      await waitFor(() => {
        expect(screen.getByTestId('command-chip')).toBeInTheDocument()
        expect(screen.getByTestId('command-chip')).toHaveTextContent('model')
      })
    })
  })

  // ===========================================================================
  // UI-6: Handle keyboard navigation (Arrow keys)
  // ===========================================================================

  describe('UI-6: Should handle keyboard navigation (Arrow keys)', () => {
    // CIUA-050: ArrowDown navigates to next item
    it('CIUA-050: ArrowDown moves selection to next command', async () => {
      const user = userEvent.setup()
      const navigateDown = vi.fn()
      setMockHookReturn({
        navigateDown,
        items: mockCommands,
      })

      render(<ChatInput />)

      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/')

      await waitFor(() => {
        expect(screen.getByRole('listbox')).toBeInTheDocument()
      })

      await user.keyboard('{ArrowDown}')

      expect(navigateDown).toHaveBeenCalled()
    })

    // CIUA-051: ArrowUp navigates to previous item
    it('CIUA-051: ArrowUp moves selection to previous command', async () => {
      const user = userEvent.setup()
      const navigateUp = vi.fn()
      setMockHookReturn({
        navigateUp,
        items: mockCommands,
      })

      render(<ChatInput />)

      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/')

      await waitFor(() => {
        expect(screen.getByRole('listbox')).toBeInTheDocument()
      })

      await user.keyboard('{ArrowUp}')

      expect(navigateUp).toHaveBeenCalled()
    })

    // CIUA-052: Arrow keys captured by autocomplete when open
    it('CIUA-052: arrow keys are captured by autocomplete when open', async () => {
      const user = userEvent.setup()
      const navigateDown = vi.fn()
      setMockHookReturn({
        navigateDown,
        items: mockCommands,
      })

      render(<ChatInput />)

      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/clear')

      await waitFor(() => {
        expect(screen.getByRole('listbox')).toBeInTheDocument()
      })

      await user.keyboard('{ArrowDown}')

      // navigateDown should have been called (arrow key consumed by autocomplete)
      expect(navigateDown).toHaveBeenCalled()
    })
  })

  // ===========================================================================
  // UI-7: Close autocomplete on Escape
  // ===========================================================================

  describe('UI-7: Should close autocomplete on Escape', () => {
    // CIUA-060: Escape closes autocomplete
    it('CIUA-060: pressing Escape closes autocomplete dropdown', async () => {
      const user = userEvent.setup()
      const close = vi.fn()
      setMockHookReturn({
        close,
        items: mockCommands,
      })

      render(<ChatInput />)

      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/')

      await waitFor(() => {
        expect(screen.getByRole('listbox')).toBeInTheDocument()
      })

      await user.keyboard('{Escape}')

      expect(close).toHaveBeenCalled()
    })

    // CIUA-061: Focus stays on input after Escape
    it('CIUA-061: focus remains on input after closing with Escape', async () => {
      const user = userEvent.setup()
      setMockHookReturn({
        items: mockCommands,
      })

      render(<ChatInput />)

      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/')

      await waitFor(() => {
        expect(screen.getByRole('listbox')).toBeInTheDocument()
      })

      await user.keyboard('{Escape}')

      // Focus should still be on input
      expect(input).toHaveFocus()
    })

    // CIUA-062: Input value preserved after Escape
    it('CIUA-062: input text is preserved after closing with Escape', async () => {
      const user = userEvent.setup()
      setMockHookReturn({
        items: mockCommands,
      })

      render(<ChatInput />)

      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/cle')

      await waitFor(() => {
        expect(screen.getByRole('listbox')).toBeInTheDocument()
      })

      await user.keyboard('{Escape}')

      // Input should still have the typed value
      expect(input).toHaveTextContent('/cle')
    })
  })

  // ===========================================================================
  // UI-8: Complete command on Tab or Enter
  // ===========================================================================

  describe('UI-8: Should complete command on Tab or Enter', () => {
    // CIUA-070: Enter selects current command
    it('CIUA-070: Enter selects and inserts command chip', async () => {
      const user = userEvent.setup()
      const selectCurrent = vi.fn(() => '/clear')
      setMockHookReturn({
        selectCurrent,
        items: mockCommands,
      })

      render(<ChatInput />)

      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/cl')

      await waitFor(() => {
        expect(screen.getByRole('listbox')).toBeInTheDocument()
      })

      await user.keyboard('{Enter}')

      expect(selectCurrent).toHaveBeenCalled()
      // Chip should appear
      await waitFor(() => {
        expect(screen.getByTestId('command-chip')).toHaveTextContent('clear')
      })
    })

    // CIUA-071: Tab selects current command
    it('CIUA-071: Tab selects and inserts command chip', async () => {
      const user = userEvent.setup()
      const selectCurrent = vi.fn(() => '/compact')
      setMockHookReturn({
        selectCurrent,
        items: mockCommands,
      })

      render(<ChatInput />)

      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/com')

      await waitFor(() => {
        expect(screen.getByRole('listbox')).toBeInTheDocument()
      })

      await user.keyboard('{Tab}')

      expect(selectCurrent).toHaveBeenCalled()
      await waitFor(() => {
        expect(screen.getByTestId('command-chip')).toHaveTextContent('compact')
      })
    })

    // CIUA-072: Autocomplete closes after selection
    it('CIUA-072: autocomplete closes after command selection', async () => {
      const user = userEvent.setup()
      const close = vi.fn()
      setMockHookReturn({
        selectCurrent: vi.fn(() => '/clear'),
        close,
        items: mockCommands,
      })

      render(<ChatInput />)

      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/cl')

      await waitFor(() => {
        expect(screen.getByRole('listbox')).toBeInTheDocument()
      })

      await user.keyboard('{Enter}')

      // After selection, the autocomplete should close
      await waitFor(() => {
        expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
      })
    })

    // CIUA-073: Enter sends message if autocomplete is closed
    it('CIUA-073: Enter sends message when autocomplete is closed', async () => {
      const user = userEvent.setup()
      const onSend = vi.fn()

      render(<ChatInput onSend={onSend} />)

      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, 'hello world')

      // No autocomplete (not starting with /)
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument()

      await user.keyboard('{Enter}')

      expect(onSend).toHaveBeenCalledWith('hello world')
    })
  })

  // ===========================================================================
  // Edge Cases
  // ===========================================================================

  describe('Edge Cases', () => {
    // CIUA-090: Handles empty command list gracefully
    it('CIUA-090: handles empty command list gracefully', async () => {
      const user = userEvent.setup()
      setMockHookReturn({
        items: [],
        selectCurrent: vi.fn(() => null),
      })

      render(<ChatInput />)

      const input = await screen.findByRole('textbox', { name: 'Chat input' })
      await user.type(input, '/xyz')

      // Should show autocomplete with empty state
      await waitFor(() => {
        expect(screen.getByRole('listbox')).toBeInTheDocument()
        expect(screen.getByText(/no matching commands/i)).toBeInTheDocument()
      })
    })

    // CIUA-091: Disabled input does not accept typing
    it('CIUA-091: disabled input does not accept typing', async () => {
      render(<ChatInput disabled />)

      const input = await screen.findByRole('textbox', { name: 'Chat input' })

      // Tiptap disabled editor has contenteditable="false"
      expect(input).toHaveAttribute('contenteditable', 'false')
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    })

    // CIUA-092: Rapid typing does not cause flickering
    it('CIUA-092: rapid typing maintains stable autocomplete state', async () => {
      const user = userEvent.setup()
      setMockHookReturn({
        items: mockCommands,
      })

      render(<ChatInput />)

      const input = await screen.findByRole('textbox', { name: 'Chat input' })

      // Type rapidly
      await user.type(input, '/clear')

      // Should have a single stable listbox
      const listboxes = screen.queryAllByRole('listbox')
      expect(listboxes).toHaveLength(1)
    })
  })
})
