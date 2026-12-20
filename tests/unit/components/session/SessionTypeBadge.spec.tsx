/**
 * SessionTypeBadge Component Unit Tests
 *
 * Story 3.15: Session Metadata Display
 *
 * Test ID Convention: 3.15-BADGE-{SEQ}
 */

import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { SessionTypeBadge } from '@/components/session/SessionTypeBadge'

// =============================================================================
// Type Rendering Tests
// =============================================================================

describe('SessionTypeBadge', () => {
  // 3.15-BADGE-001: Renders daily badge correctly
  it('3.15-BADGE-001: renders daily badge with correct label', () => {
    render(<SessionTypeBadge type="daily" />)
    expect(screen.getByText('Daily')).toBeInTheDocument()
  })

  // 3.15-BADGE-002: Renders project badge correctly
  it('3.15-BADGE-002: renders project badge with correct label', () => {
    render(<SessionTypeBadge type="project" />)
    expect(screen.getByText('Project')).toBeInTheDocument()
  })

  // 3.15-BADGE-003: Renders inbox badge correctly
  it('3.15-BADGE-003: renders inbox badge with correct label', () => {
    render(<SessionTypeBadge type="inbox" />)
    expect(screen.getByText('Inbox')).toBeInTheDocument()
  })

  // 3.15-BADGE-004: Renders adhoc badge correctly
  it('3.15-BADGE-004: renders adhoc badge with correct label', () => {
    render(<SessionTypeBadge type="adhoc" />)
    expect(screen.getByText('Ad-hoc')).toBeInTheDocument()
  })

  // 3.15-BADGE-005: Shows icon by default
  it('3.15-BADGE-005: shows icon by default', () => {
    render(<SessionTypeBadge type="daily" />)
    // Icon should be rendered with aria-hidden
    const icon = document.querySelector('[aria-hidden="true"]')
    expect(icon).toBeInTheDocument()
  })

  // 3.15-BADGE-006: Hides icon when showIcon=false
  it('3.15-BADGE-006: hides icon when showIcon is false', () => {
    render(<SessionTypeBadge type="daily" showIcon={false} />)
    // No icon should be present
    const icon = document.querySelector('[aria-hidden="true"]')
    expect(icon).not.toBeInTheDocument()
  })

  // 3.15-BADGE-007: Applies correct styling for daily type
  it('3.15-BADGE-007: applies correct styling for daily type', () => {
    render(<SessionTypeBadge type="daily" data-testid="badge" />)
    const badge = screen.getByTestId('badge')
    expect(badge.className).toContain('text-orion-gold')
  })

  // 3.15-BADGE-008: Accepts additional className
  it('3.15-BADGE-008: accepts additional className', () => {
    render(<SessionTypeBadge type="daily" className="custom-class" data-testid="badge" />)
    const badge = screen.getByTestId('badge')
    expect(badge.className).toContain('custom-class')
  })

  // 3.15-BADGE-009: Uses rounded-none for Editorial Luxury aesthetic
  it('3.15-BADGE-009: uses rounded-none for sharp corners', () => {
    render(<SessionTypeBadge type="daily" data-testid="badge" />)
    const badge = screen.getByTestId('badge')
    expect(badge.className).toContain('rounded-none')
  })

  // 3.15-BADGE-010: Uses uppercase text styling
  it('3.15-BADGE-010: uses uppercase text styling', () => {
    render(<SessionTypeBadge type="daily" data-testid="badge" />)
    const badge = screen.getByTestId('badge')
    expect(badge.className).toContain('uppercase')
  })
})
