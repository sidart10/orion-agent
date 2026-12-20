/**
 * Dialog Component Unit Tests
 *
 * Story 1.10: Dialog Component Hierarchy
 * Tests cover Dialog rendering, Editorial Luxury styling, and accessibility
 * required by the UI reorganization plan.
 *
 * Note: Focus trapping, Escape key, and scroll lock are handled by
 * Radix Dialog primitives and tested by the Radix team.
 * We test Orion-specific styling and composition.
 *
 * Test ID Convention: 1.10-UNIT-{SEQ}
 */

import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog'

// =============================================================================
// 1.1 Rendering Tests
// =============================================================================

describe('Dialog Rendering', () => {
  it('1.10-UNIT-001: Dialog renders content when open', () => {
    render(
      <Dialog open>
        <DialogContent data-testid="dialog-content">
          <DialogHeader>
            <DialogTitle>Test Dialog</DialogTitle>
            <DialogDescription>A test description</DialogDescription>
          </DialogHeader>
          <p>Body content</p>
        </DialogContent>
      </Dialog>
    )
    expect(screen.getByTestId('dialog-content')).toBeInTheDocument()
    expect(screen.getByText('Test Dialog')).toBeInTheDocument()
    expect(screen.getByText('A test description')).toBeInTheDocument()
    expect(screen.getByText('Body content')).toBeInTheDocument()
  })

  it('1.10-UNIT-002: Dialog does not render content when closed', () => {
    render(
      <Dialog open={false}>
        <DialogContent data-testid="dialog-content">
          <DialogTitle>Hidden</DialogTitle>
        </DialogContent>
      </Dialog>
    )
    expect(screen.queryByTestId('dialog-content')).not.toBeInTheDocument()
  })
})

// =============================================================================
// 1.2 Editorial Luxury Styling Tests
// =============================================================================

describe('Dialog Editorial Luxury Styling', () => {
  it('1.10-UNIT-003: DialogContent avoids rounded utility classes', () => {
    render(
      <Dialog open>
        <DialogContent data-testid="dialog-content">
          <DialogTitle>Styled</DialogTitle>
        </DialogContent>
      </Dialog>
    )
    const content = screen.getByTestId('dialog-content')
    expect(content.className).not.toMatch(/\brounded-/)
  })

  it('1.10-UNIT-004: DialogContent has border-orion-border', () => {
    render(
      <Dialog open>
        <DialogContent data-testid="dialog-content">
          <DialogTitle>Styled</DialogTitle>
        </DialogContent>
      </Dialog>
    )
    const content = screen.getByTestId('dialog-content')
    expect(content.className).toContain('border-orion-border')
  })

  it('1.10-UNIT-005: DialogContent has bg-orion-surface', () => {
    render(
      <Dialog open>
        <DialogContent data-testid="dialog-content">
          <DialogTitle>Styled</DialogTitle>
        </DialogContent>
      </Dialog>
    )
    const content = screen.getByTestId('dialog-content')
    expect(content.className).toContain('bg-orion-surface')
  })

  it('1.10-UNIT-006: DialogContent has 200ms entrance animation', () => {
    render(
      <Dialog open>
        <DialogContent data-testid="dialog-content">
          <DialogTitle>Styled</DialogTitle>
        </DialogContent>
      </Dialog>
    )
    const content = screen.getByTestId('dialog-content')
    expect(content.className).toContain('duration-200')
  })
})

// =============================================================================
// 1.3 Sub-component Styling Tests
// =============================================================================

describe('Dialog Sub-component Styling', () => {
  it('1.10-UNIT-007: DialogTitle has text-orion-fg', () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle data-testid="dialog-title">My Title</DialogTitle>
        </DialogContent>
      </Dialog>
    )
    const title = screen.getByTestId('dialog-title')
    expect(title).toHaveTextContent('My Title')
    expect(title.className).toContain('text-orion-fg')
  })

  it('1.10-UNIT-008: DialogTitle has font-semibold', () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle data-testid="dialog-title">My Title</DialogTitle>
        </DialogContent>
      </Dialog>
    )
    const title = screen.getByTestId('dialog-title')
    expect(title.className).toContain('font-semibold')
  })

  it('1.10-UNIT-009: DialogDescription has text-orion-fg-muted', () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Title</DialogTitle>
          <DialogDescription data-testid="dialog-desc">Desc</DialogDescription>
        </DialogContent>
      </Dialog>
    )
    const desc = screen.getByTestId('dialog-desc')
    expect(desc).toHaveTextContent('Desc')
    expect(desc.className).toContain('text-orion-fg-muted')
  })
})

// =============================================================================
// 1.4 Sub-component Rendering Tests
// =============================================================================

describe('Dialog Sub-component Rendering', () => {
  it('1.10-UNIT-010: DialogHeader renders children', () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogHeader data-testid="dialog-header">
            <DialogTitle>Title</DialogTitle>
          </DialogHeader>
        </DialogContent>
      </Dialog>
    )
    expect(screen.getByTestId('dialog-header')).toHaveTextContent('Title')
  })

  it('1.10-UNIT-011: DialogFooter renders children', () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Title</DialogTitle>
          <DialogFooter data-testid="dialog-footer">
            <button>Cancel</button>
            <button>Confirm</button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )
    const footer = screen.getByTestId('dialog-footer')
    expect(footer).toHaveTextContent('Cancel')
    expect(footer).toHaveTextContent('Confirm')
  })
})

// =============================================================================
// 1.5 Accessibility Tests
// =============================================================================

describe('Dialog Accessibility', () => {
  it('1.10-UNIT-012: Close button has sr-only label', () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Accessible</DialogTitle>
        </DialogContent>
      </Dialog>
    )
    expect(screen.getByText('Close')).toHaveClass('sr-only')
  })

  it('1.10-UNIT-014: DialogContent can suppress the built-in close button', () => {
    render(
      <Dialog open>
        <DialogContent showCloseButton={false}>
          <DialogTitle>Accessible</DialogTitle>
        </DialogContent>
      </Dialog>
    )
    expect(screen.queryByText('Close')).not.toBeInTheDocument()
  })

  it('1.10-UNIT-013: Renders as a dialog role', () => {
    render(
      <Dialog open>
        <DialogContent>
          <DialogTitle>Dialog</DialogTitle>
        </DialogContent>
      </Dialog>
    )
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })
})
