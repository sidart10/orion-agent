/**
 * StatusDot Component Tests
 */

import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { StatusDot } from '@/components/chat/ActivityStreamV3/StatusDot'

describe('StatusDot', () => {
  it('renders with gold background by default', () => {
    render(<StatusDot isActive={false} />)

    const dot = screen.getByTestId('status-dot')
    expect(dot).toHaveClass('bg-orion-gold')
  })

  it('applies pulse animation when active', () => {
    render(<StatusDot isActive={true} />)

    const dot = screen.getByTestId('status-dot')
    expect(dot).toHaveClass('status-dot-active')
  })

  it('does not apply pulse animation when inactive', () => {
    render(<StatusDot isActive={false} />)

    const dot = screen.getByTestId('status-dot')
    expect(dot).not.toHaveClass('status-dot-active')
  })

  it('shows error styling when hasError is true', () => {
    render(<StatusDot isActive={false} hasError={true} />)

    const dot = screen.getByTestId('status-dot')
    expect(dot).toHaveClass('bg-orion-error')
    expect(dot).not.toHaveClass('bg-orion-gold')
  })

  it('does not pulse when error even if active', () => {
    render(<StatusDot isActive={true} hasError={true} />)

    const dot = screen.getByTestId('status-dot')
    expect(dot).not.toHaveClass('status-dot-active')
  })

  it('has aria-hidden for accessibility', () => {
    render(<StatusDot isActive={false} />)

    const dot = screen.getByTestId('status-dot')
    expect(dot).toHaveAttribute('aria-hidden', 'true')
  })

  it('applies custom className', () => {
    render(<StatusDot isActive={false} className="mt-2" />)

    const dot = screen.getByTestId('status-dot')
    expect(dot).toHaveClass('mt-2')
  })

  it('has correct size classes', () => {
    render(<StatusDot isActive={false} />)

    const dot = screen.getByTestId('status-dot')
    expect(dot).toHaveClass('w-2', 'h-2')
  })

  it('has rounded-full class', () => {
    render(<StatusDot isActive={false} />)

    const dot = screen.getByTestId('status-dot')
    expect(dot).toHaveClass('rounded-full')
  })
})
