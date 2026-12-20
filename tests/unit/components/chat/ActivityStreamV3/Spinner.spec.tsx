/**
 * Spinner Component Tests
 */

import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { Spinner } from '@/components/chat/ActivityStreamV3/Spinner'

describe('Spinner', () => {
  it('renders with default md size', () => {
    render(<Spinner />)

    const spinner = screen.getByTestId('spinner')
    expect(spinner).toHaveClass('w-3', 'h-3')
  })

  it('renders with sm size when specified', () => {
    render(<Spinner size="sm" />)

    const spinner = screen.getByTestId('spinner')
    expect(spinner).toHaveClass('w-2', 'h-2')
  })

  it('has gold border for visibility', () => {
    render(<Spinner />)

    const spinner = screen.getByTestId('spinner')
    expect(spinner).toHaveClass('border-orion-gold')
  })

  it('has transparent top border for animation', () => {
    render(<Spinner />)

    const spinner = screen.getByTestId('spinner')
    expect(spinner).toHaveClass('border-t-transparent')
  })

  it('has spin animation', () => {
    render(<Spinner />)

    const spinner = screen.getByTestId('spinner')
    expect(spinner).toHaveClass('animate-spin')
  })

  it('is rounded (circular)', () => {
    render(<Spinner />)

    const spinner = screen.getByTestId('spinner')
    expect(spinner).toHaveClass('rounded-full')
  })

  it('has aria-hidden for accessibility', () => {
    render(<Spinner />)

    const spinner = screen.getByTestId('spinner')
    expect(spinner).toHaveAttribute('aria-hidden', 'true')
  })

  it('applies custom className', () => {
    render(<Spinner className="ml-2" />)

    const spinner = screen.getByTestId('spinner')
    expect(spinner).toHaveClass('ml-2')
  })
})
