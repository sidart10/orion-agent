/**
 * CommandAutocompleteItem Component Tests (V3 Visual Redesign)
 * Epic A5: Slash Commands - Phase 2
 *
 * Tests for the v3 command row:
 * - Gold slash prefix
 * - Dot separator between name and description
 * - Active state: gold left bar + elevated bg
 * - Hover state: white bar + elevated bg
 * - Match highlighting with gold color
 * - No source badges
 * - 38px height, 6px horizontal margin
 *
 * Test ID Convention: CACI-{SEQ}
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { createCommand } from '../../../../fixtures/commands'

import { CommandAutocompleteItem } from '@/components/chat/CommandAutocomplete/CommandAutocompleteItem'

// =============================================================================
// Test Setup
// =============================================================================

describe('CommandAutocompleteItem (V3)', () => {
  // ===========================================================================
  // Rendering
  // ===========================================================================

  describe('Rendering', () => {
    it('CACI-001: renders command name with slash prefix', () => {
      const command = createCommand({ name: '/clear' })
      render(
        <CommandAutocompleteItem
          command={command}
          isSelected={false}
          onSelect={vi.fn()}
          onHover={vi.fn()}
        />
      )
      // Slash and name should be separate spans
      expect(screen.getByTestId('command-slash')).toHaveTextContent('/')
      expect(screen.getByTestId('command-name-text')).toHaveTextContent('clear')
    })

    it('CACI-002: renders command description', () => {
      const command = createCommand({
        name: '/clear',
        description: 'Clear conversation history',
      })
      render(
        <CommandAutocompleteItem
          command={command}
          isSelected={false}
          onSelect={vi.fn()}
          onHover={vi.fn()}
        />
      )
      expect(screen.getByTestId('command-description')).toHaveTextContent(
        'Clear conversation history'
      )
    })

    it('CACI-003: does NOT render source badges', () => {
      const command = createCommand({ source: 'frontend' })
      render(
        <CommandAutocompleteItem
          command={command}
          isSelected={false}
          onSelect={vi.fn()}
          onHover={vi.fn()}
        />
      )
      // V3: No source badges at all
      expect(screen.queryByText('Frontend')).not.toBeInTheDocument()
      expect(screen.queryByText('SDK')).not.toBeInTheDocument()
      expect(screen.queryByText('Skill')).not.toBeInTheDocument()
      expect(screen.queryByText('Built-in')).not.toBeInTheDocument()
      expect(screen.queryByText('Custom')).not.toBeInTheDocument()
    })

    it('CACI-004: renders dot separator between name and description', () => {
      const command = createCommand({ name: '/clear', description: 'Clear conversation' })
      render(
        <CommandAutocompleteItem
          command={command}
          isSelected={false}
          onSelect={vi.fn()}
          onHover={vi.fn()}
        />
      )
      const sep = screen.getByTestId('command-separator')
      expect(sep).toBeInTheDocument()
    })

    it('CACI-005: slash prefix has gold-soft color', () => {
      const command = createCommand({ name: '/clear' })
      render(
        <CommandAutocompleteItem
          command={command}
          isSelected={false}
          onSelect={vi.fn()}
          onHover={vi.fn()}
        />
      )
      const slash = screen.getByTestId('command-slash')
      expect(slash).toHaveClass(/text-orion-gold/)
    })
  })

  // ===========================================================================
  // Match Highlighting
  // ===========================================================================

  describe('Match Highlighting', () => {
    it('CACI-010: highlights matched characters in name with gold', () => {
      const command = createCommand({ name: '/clear' })
      render(
        <CommandAutocompleteItem
          command={command}
          isSelected={false}
          onSelect={vi.fn()}
          onHover={vi.fn()}
          searchQuery="/cle"
        />
      )
      const highlights = screen.getAllByTestId('highlight-match')
      expect(highlights.length).toBeGreaterThan(0)
      // Match should be gold colored
      expect(highlights[0]).toHaveClass(/text-orion-gold/)
    })

    it('CACI-012: no highlighting when searchQuery empty', () => {
      const command = createCommand({ name: '/clear' })
      render(
        <CommandAutocompleteItem
          command={command}
          isSelected={false}
          onSelect={vi.fn()}
          onHover={vi.fn()}
          searchQuery=""
        />
      )
      expect(screen.queryAllByTestId('highlight-match')).toHaveLength(0)
    })
  })

  // ===========================================================================
  // Selection States
  // ===========================================================================

  describe('Selection States', () => {
    it('CACI-020: unselected state has no gold bar', () => {
      const command = createCommand()
      render(
        <CommandAutocompleteItem
          command={command}
          isSelected={false}
          onSelect={vi.fn()}
          onHover={vi.fn()}
        />
      )
      const item = screen.getByRole('option')
      // Active bar pseudo-element is transparent when not selected
      // The element should not have the 'active' marker class
      expect(item).not.toHaveAttribute('data-active', 'true')
    })

    it('CACI-021: selected state has data-active=true', () => {
      const command = createCommand()
      render(
        <CommandAutocompleteItem
          command={command}
          isSelected={true}
          onSelect={vi.fn()}
          onHover={vi.fn()}
        />
      )
      const item = screen.getByRole('option')
      expect(item).toHaveAttribute('data-active', 'true')
    })

    it('CACI-022: selected state has elevated background', () => {
      const command = createCommand()
      render(
        <CommandAutocompleteItem
          command={command}
          isSelected={true}
          onSelect={vi.fn()}
          onHover={vi.fn()}
        />
      )
      const item = screen.getByRole('option')
      expect(item).toHaveClass(/bg-orion-bg-tertiary/)
    })

    it('CACI-024: aria-selected=true when selected', () => {
      const command = createCommand()
      render(
        <CommandAutocompleteItem
          command={command}
          isSelected={true}
          onSelect={vi.fn()}
          onHover={vi.fn()}
        />
      )
      const item = screen.getByRole('option')
      expect(item).toHaveAttribute('aria-selected', 'true')
    })

    it('CACI-025: aria-selected=false when not selected', () => {
      const command = createCommand()
      render(
        <CommandAutocompleteItem
          command={command}
          isSelected={false}
          onSelect={vi.fn()}
          onHover={vi.fn()}
        />
      )
      const item = screen.getByRole('option')
      expect(item).toHaveAttribute('aria-selected', 'false')
    })
  })

  // ===========================================================================
  // Interactions
  // ===========================================================================

  describe('Interactions', () => {
    it('CACI-030: click calls onSelect', () => {
      const command = createCommand()
      const onSelect = vi.fn()
      render(
        <CommandAutocompleteItem
          command={command}
          isSelected={false}
          onSelect={onSelect}
          onHover={vi.fn()}
        />
      )
      fireEvent.click(screen.getByRole('option'))
      expect(onSelect).toHaveBeenCalledTimes(1)
    })

    it('CACI-031: mouse enter calls onHover', () => {
      const command = createCommand()
      const onHover = vi.fn()
      render(
        <CommandAutocompleteItem
          command={command}
          isSelected={false}
          onSelect={vi.fn()}
          onHover={onHover}
        />
      )
      fireEvent.mouseEnter(screen.getByRole('option'))
      expect(onHover).toHaveBeenCalledTimes(1)
    })
  })

  // ===========================================================================
  // Accessibility
  // ===========================================================================

  describe('Accessibility', () => {
    it('CACI-040: has role=option', () => {
      const command = createCommand()
      render(
        <CommandAutocompleteItem
          command={command}
          isSelected={false}
          onSelect={vi.fn()}
          onHover={vi.fn()}
        />
      )
      expect(screen.getByRole('option')).toBeInTheDocument()
    })

    it('CACI-041: has unique id for aria-activedescendant', () => {
      const command = createCommand({ name: '/clear' })
      render(
        <CommandAutocompleteItem
          command={command}
          isSelected={false}
          onSelect={vi.fn()}
          onHover={vi.fn()}
        />
      )
      const item = screen.getByRole('option')
      expect(item).toHaveAttribute('id')
      expect(item.id).toMatch(/command-option/)
    })
  })
})
