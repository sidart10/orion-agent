/**
 * BreathingDots Component Unit Tests
 *
 * Sidebar Final Implementation Phase 2 - Task 3
 *
 * Test ID Convention: SIDEBAR-DOTS-{SEQ}
 */

import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { BreathingDots } from '@/components/session/BreathingDots'

// =============================================================================
// Rendering Tests
// =============================================================================

describe('BreathingDots', () => {
  // SIDEBAR-DOTS-001: Renders 3 dots
  it('SIDEBAR-DOTS-001: renders 3 dots', () => {
    const { container } = render(<BreathingDots />)
    const dots = container.querySelectorAll('.rounded-full')
    expect(dots).toHaveLength(3)
  })

  // SIDEBAR-DOTS-002: Has correct aria-label for accessibility
  it('SIDEBAR-DOTS-002: has correct aria-label for accessibility', () => {
    render(<BreathingDots />)
    const status = screen.getByRole('status')
    expect(status).toHaveAttribute('aria-label', 'Session is processing')
  })

  // SIDEBAR-DOTS-003: Applies custom className
  it('SIDEBAR-DOTS-003: applies custom className', () => {
    const { container } = render(<BreathingDots className="custom-test-class" />)
    const wrapper = container.firstChild as HTMLElement
    expect(wrapper.className).toContain('custom-test-class')
  })

  // SIDEBAR-DOTS-004: Each dot has breathing animation class
  it('SIDEBAR-DOTS-004: each dot has breathing animation class', () => {
    const { container } = render(<BreathingDots />)
    expect(container.querySelector('.breathing-dot-1')).toBeInTheDocument()
    expect(container.querySelector('.breathing-dot-2')).toBeInTheDocument()
    expect(container.querySelector('.breathing-dot-3')).toBeInTheDocument()
  })

  // SIDEBAR-DOTS-005: Dots use orion-gold background color
  it('SIDEBAR-DOTS-005: dots use orion-gold background color', () => {
    const { container } = render(<BreathingDots />)
    const dots = container.querySelectorAll('.bg-orion-gold')
    expect(dots).toHaveLength(3)
  })

  // SIDEBAR-DOTS-006: Container has flex layout
  it('SIDEBAR-DOTS-006: container has flex layout', () => {
    const { container } = render(<BreathingDots />)
    const wrapper = container.firstChild as HTMLElement
    expect(wrapper.className).toContain('flex')
    expect(wrapper.className).toContain('items-center')
  })
})
