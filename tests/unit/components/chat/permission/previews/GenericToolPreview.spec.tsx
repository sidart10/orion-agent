/**
 * GenericToolPreview Component Tests
 * Phase 2: Preview Components for Permission UI
 * Epic A2: Progressive Permission UI
 *
 * Test IDs: GEN-PREV-001 through GEN-PREV-015
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { GenericToolPreview } from '@/components/chat/permission/previews/GenericToolPreview'

describe('GenericToolPreview Component', () => {
  describe('Layout', () => {
    it('GEN-PREV-001: renders tool icon (default wrench)', () => {
      render(<GenericToolPreview toolName="CustomTool" input={{}} />)

      const icon = screen.getByTestId('wrench-icon')
      expect(icon).toBeInTheDocument()
    })

    it('GEN-PREV-002: shows "Use {toolName}" label', () => {
      render(<GenericToolPreview toolName="DatabaseQuery" input={{}} />)

      // "Use" and tool name are in separate spans
      expect(screen.getByText(/Use/)).toBeInTheDocument()
      expect(screen.getByText('DatabaseQuery')).toBeInTheDocument()
    })

    it('GEN-PREV-003: renders JsonDataRenderer for input', () => {
      render(
        <GenericToolPreview
          toolName="CustomTool"
          input={{ key: 'value' }}
        />
      )

      const jsonRenderer = screen.getByTestId('json-data-renderer')
      expect(jsonRenderer).toBeInTheDocument()
    })
  })

  describe('Input Display', () => {
    it('GEN-PREV-004: displays input object via JsonDataRenderer', () => {
      render(
        <GenericToolPreview
          toolName="CustomTool"
          input={{ action: 'create', target: 'user' }}
        />
      )

      const jsonRenderer = screen.getByTestId('json-data-renderer')
      expect(jsonRenderer).toHaveTextContent('action')
      expect(jsonRenderer).toHaveTextContent('create')
      expect(jsonRenderer).toHaveTextContent('target')
      expect(jsonRenderer).toHaveTextContent('user')
    })

    it('GEN-PREV-005: handles null input gracefully', () => {
      render(<GenericToolPreview toolName="CustomTool" input={null} />)

      const emptyState = screen.getByTestId('no-input-state')
      expect(emptyState).toBeInTheDocument()
      expect(emptyState).toHaveTextContent(/no input/i)
    })

    it('GEN-PREV-006: handles undefined input gracefully', () => {
      render(<GenericToolPreview toolName="CustomTool" input={undefined} />)

      const emptyState = screen.getByTestId('no-input-state')
      expect(emptyState).toBeInTheDocument()
      expect(emptyState).toHaveTextContent(/no input/i)
    })

    it('GEN-PREV-007: handles primitive string input', () => {
      render(
        <GenericToolPreview
          toolName="CustomTool"
          input="simple string value"
        />
      )

      expect(screen.getByText(/simple string value/)).toBeInTheDocument()
    })

    it('GEN-PREV-008: handles array input', () => {
      render(
        <GenericToolPreview
          toolName="CustomTool"
          input={['item1', 'item2', 'item3']}
        />
      )

      expect(screen.getByText(/item1/)).toBeInTheDocument()
      expect(screen.getByText(/item2/)).toBeInTheDocument()
      expect(screen.getByText(/item3/)).toBeInTheDocument()
    })
  })

  describe('Styling', () => {
    it('GEN-PREV-009: icon has muted color by default', () => {
      render(<GenericToolPreview toolName="CustomTool" input={{}} />)

      const icon = screen.getByTestId('wrench-icon')
      expect(icon).toHaveClass('text-orion-fg-muted')
    })

    it('GEN-PREV-010: input area has code styling (monospace font)', () => {
      render(
        <GenericToolPreview
          toolName="CustomTool"
          input={{ code: true }}
        />
      )

      const jsonRenderer = screen.getByTestId('json-data-renderer')
      expect(jsonRenderer).toHaveClass('font-mono')
    })
  })

  describe('Danger Handling', () => {
    it('GEN-PREV-011: passes isDangerous to JsonDataRenderer', () => {
      render(
        <GenericToolPreview
          toolName="DangerousTool"
          input={{ destructive: true }}
          isDangerous={true}
        />
      )

      const jsonRenderer = screen.getByTestId('json-data-renderer')
      expect(jsonRenderer).toHaveAttribute('data-dangerous', 'true')
    })

    it('GEN-PREV-012: shows danger styling when isDangerous is true', () => {
      render(
        <GenericToolPreview
          toolName="DangerousTool"
          input={{}}
          isDangerous={true}
        />
      )

      const iconContainer = screen.getByTestId('icon-container')
      expect(iconContainer).toHaveClass('bg-orion-error/10')

      const icon = screen.getByTestId('wrench-icon')
      expect(icon).toHaveClass('text-orion-error')
    })
  })

  describe('Truncation', () => {
    it('GEN-PREV-013: truncates large input objects', () => {
      const largeInput = {
        field1: 'value1',
        field2: 'value2',
        field3: 'value3',
        field4: 'value4',
        field5: 'value5',
        nested: {
          a: 'a',
          b: 'b',
          deep: {
            c: 'c',
            d: 'd',
            evenDeeper: {
              e: 'e',
            },
          },
        },
      }
      render(<GenericToolPreview toolName="CustomTool" input={largeInput} />)

      const jsonRenderer = screen.getByTestId('json-data-renderer')
      // Should show truncation indicator
      expect(jsonRenderer).toHaveAttribute('data-truncated', 'true')
    })

    it('GEN-PREV-014: shows "Show more" button for truncated input', () => {
      const largeInput = Object.fromEntries(
        Array.from({ length: 20 }, (_, i) => [`key${i}`, `value${i}`])
      )
      render(<GenericToolPreview toolName="CustomTool" input={largeInput} />)

      const showMoreButton = screen.getByRole('button', { name: /show more/i })
      expect(showMoreButton).toBeInTheDocument()
    })

    it('GEN-PREV-015: expands truncated input on "Show more" click', async () => {
      const user = userEvent.setup()
      const largeInput = Object.fromEntries(
        Array.from({ length: 20 }, (_, i) => [`key${i}`, `value${i}`])
      )
      render(<GenericToolPreview toolName="CustomTool" input={largeInput} />)

      const showMoreButton = screen.getByRole('button', { name: /show more/i })
      await user.click(showMoreButton)

      // After expansion, should show all keys
      expect(screen.getByText(/key19/)).toBeInTheDocument()
      // Button should change to "Show less"
      expect(screen.getByRole('button', { name: /show less/i })).toBeInTheDocument()
    })
  })
})
