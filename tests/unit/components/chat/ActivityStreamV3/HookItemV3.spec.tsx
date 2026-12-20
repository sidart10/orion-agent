/**
 * HookItemV3 Component Tests
 */

import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { HookItemV3 } from '@/components/chat/ActivityStreamV3/HookItemV3'

describe('HookItemV3', () => {
  const defaultProps = {
    name: 'memory-awareness.mjs',
    success: true,
  }

  it('renders hook name', () => {
    render(<HookItemV3 {...defaultProps} />)

    expect(screen.getByTestId('hook-name')).toHaveTextContent('memory-awareness.mjs')
  })

  it('shows success icon when success is true', () => {
    render(<HookItemV3 {...defaultProps} success={true} />)

    expect(screen.getByTestId('success-icon')).toBeInTheDocument()
  })

  it('shows error icon when success is false', () => {
    render(<HookItemV3 {...defaultProps} success={false} />)

    expect(screen.getByTestId('error-icon')).toBeInTheDocument()
  })

  it('shows event type badge when provided', () => {
    render(<HookItemV3 {...defaultProps} hookEventType="UserPromptSubmit" />)

    expect(screen.getByTestId('event-type-badge')).toHaveTextContent('UserPromptSubmit')
  })

  it('hides event type badge when not provided', () => {
    render(<HookItemV3 {...defaultProps} />)

    expect(screen.queryByTestId('event-type-badge')).not.toBeInTheDocument()
  })

  it('shows duration when provided', () => {
    render(<HookItemV3 {...defaultProps} durationMs={45} />)

    expect(screen.getByTestId('duration')).toHaveTextContent('45ms')
  })

  it('hides duration when not provided', () => {
    render(<HookItemV3 {...defaultProps} />)

    expect(screen.queryByTestId('duration')).not.toBeInTheDocument()
  })

  it('shows error message when provided', () => {
    render(<HookItemV3 {...defaultProps} success={false} error="Hook timeout" />)

    expect(screen.getByTestId('error-message')).toHaveTextContent('Hook timeout')
  })

  it('truncates long error messages', () => {
    const longError = 'This is a very long error message that should be truncated for display purposes'
    render(<HookItemV3 {...defaultProps} success={false} error={longError} />)

    const errorEl = screen.getByTestId('error-message')
    expect(errorEl).toHaveClass('truncate', 'max-w-[150px]')
    expect(errorEl).toHaveAttribute('title', longError)
  })

  it('hides error message when not provided', () => {
    render(<HookItemV3 {...defaultProps} />)

    expect(screen.queryByTestId('error-message')).not.toBeInTheDocument()
  })

  it('applies custom className', () => {
    render(<HookItemV3 {...defaultProps} className="mt-4" />)

    expect(screen.getByTestId('hook-item-v3')).toHaveClass('mt-4')
  })

  it('renders Plug icon', () => {
    const { container } = render(<HookItemV3 {...defaultProps} />)

    // Should have at least 2 SVGs (status icon + plug icon)
    const svgs = container.querySelectorAll('svg')
    expect(svgs.length).toBeGreaterThanOrEqual(2)
  })

  it('renders with PreToolUse event type', () => {
    render(<HookItemV3 {...defaultProps} hookEventType="PreToolUse" />)

    expect(screen.getByTestId('event-type-badge')).toHaveTextContent('PreToolUse')
  })

  it('renders with PostToolUse event type', () => {
    render(<HookItemV3 {...defaultProps} hookEventType="PostToolUse" />)

    expect(screen.getByTestId('event-type-badge')).toHaveTextContent('PostToolUse')
  })
})
