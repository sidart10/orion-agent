/**
 * CommandChip Component Tests
 * Slash Command Chip
 *
 * Tests for the command chip shown in the input bar:
 * - Gold-tinted styling (orion-gold tokens)
 * - Displays command name (strips leading /)
 * - Correct CSS token classes
 */

import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'

import { CommandChip } from '@/components/chat/CommandAutocomplete/CommandChip'

describe('CommandChip', () => {
  it('renders command name without leading slash', () => {
    render(<CommandChip command="/capture" />)
    expect(screen.getByText('capture')).toBeInTheDocument()
  })

  it('has gold background (orion-gold/20)', () => {
    render(<CommandChip command="/clear" />)
    const chip = screen.getByTestId('command-chip')
    expect(chip.className).toContain('bg-orion-gold/20')
  })

  it('has gold text color', () => {
    render(<CommandChip command="/clear" />)
    const chip = screen.getByTestId('command-chip')
    expect(chip.className).toContain('text-orion-gold')
  })

  it('has gold border', () => {
    render(<CommandChip command="/clear" />)
    const chip = screen.getByTestId('command-chip')
    expect(chip.className).toContain('border-orion-gold/30')
  })

  it('has no border-radius', () => {
    render(<CommandChip command="/clear" />)
    const chip = screen.getByTestId('command-chip')
    expect(chip).not.toHaveClass(/rounded/)
  })
})
