/**
 * DangerWarning Component Tests
 * Phase 3: Memory & State Tests
 * Epic A2: Progressive Permission UI
 *
 * Test IDs: DANGER-WARN-001 through DANGER-WARN-010
 *
 * NOTE: RED PHASE - These tests are expected to FAIL.
 * The component does not exist yet.
 */

import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { DangerWarning } from '@/components/chat/permission'

describe('DangerWarning Component', () => {
  describe('Rendering', () => {
    it('DANGER-WARN-001: renders warning banner', () => {
      render(<DangerWarning />)

      const banner = screen.getByRole('alert')
      expect(banner).toBeInTheDocument()
    })

    it('DANGER-WARN-002: has red background/border via Card danger variant', () => {
      render(<DangerWarning />)

      const banner = screen.getByRole('alert')
      // Card variant="danger" applies these classes
      expect(banner).toHaveClass('bg-orion-error/10')
      expect(banner).toHaveClass('border-orion-error')
    })

    it('DANGER-WARN-003: shows AlertTriangle icon', () => {
      render(<DangerWarning />)

      // Look for the AlertTriangle icon by test ID or SVG role
      const icon = screen.getByTestId('danger-warning-icon')
      expect(icon).toBeInTheDocument()
    })

    it('DANGER-WARN-004: icon has red color', () => {
      render(<DangerWarning />)

      const icon = screen.getByTestId('danger-warning-icon')
      expect(icon).toHaveClass('text-orion-error')
    })
  })

  describe('Content', () => {
    it('DANGER-WARN-005: displays default warning message', () => {
      render(<DangerWarning />)

      expect(
        screen.getByText(/this action may have irreversible consequences/i)
      ).toBeInTheDocument()
    })

    it('DANGER-WARN-006: accepts custom message prop', () => {
      render(<DangerWarning message="This will delete files" />)

      expect(screen.getByText('This will delete files')).toBeInTheDocument()
      // Default message should not appear
      expect(
        screen.queryByText(/this action may have irreversible consequences/i)
      ).not.toBeInTheDocument()
    })

    it('DANGER-WARN-007: displays detected danger patterns', () => {
      render(<DangerWarning dangerPatterns={['rm -rf', 'sudo']} />)

      // Should display something like "Detected: rm -rf, sudo"
      expect(screen.getByText(/detected:/i)).toBeInTheDocument()
      expect(screen.getByText(/rm -rf/)).toBeInTheDocument()
      expect(screen.getByText(/sudo/)).toBeInTheDocument()
    })
  })

  describe('Styling', () => {
    it('DANGER-WARN-008: has sharp corners (0px radius)', () => {
      render(<DangerWarning />)

      const banner = screen.getByRole('alert')
      // Sharp corners enforced by global border-radius: 0 !important in design-system globals.
      // Card component provides rounded-none. No other rounded-* classes should be present.
      expect(banner.className).not.toMatch(/rounded-(?!none)/)
    })

    it('DANGER-WARN-009: has correct padding', () => {
      render(<DangerWarning />)

      const banner = screen.getByRole('alert')
      // Verify padding matches design system (p-3 or similar)
      expect(banner).toHaveClass('p-3')
    })

    it('DANGER-WARN-010: uses orion-sm font size (12px)', () => {
      render(<DangerWarning />)

      const banner = screen.getByRole('alert')
      expect(banner).toHaveClass('text-orion-sm')
    })
  })
})
