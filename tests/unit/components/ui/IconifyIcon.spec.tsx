/**
 * IconifyIcon Component Tests
 *
 * Tests for the Iconify wrapper component used for external brand logos.
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

// Mock @iconify/react to avoid network requests in tests
vi.mock('@iconify/react', () => ({
  Icon: ({ icon, className, width, height, 'aria-hidden': ariaHidden }: {
    icon: string
    className?: string
    width?: string | number
    height?: string | number
    'aria-hidden'?: boolean
  }) => (
    <span
      data-testid="iconify-icon"
      data-icon={icon}
      className={className}
      style={{ width, height }}
      aria-hidden={ariaHidden}
    />
  ),
}))

import { IconifyIcon } from '@/components/ui/IconifyIcon'

describe('IconifyIcon', () => {
  it('renders with required icon prop', () => {
    render(<IconifyIcon icon="logos:slack-icon" />)

    const iconEl = screen.getByTestId('iconify-icon')
    expect(iconEl).toBeInTheDocument()
    expect(iconEl).toHaveAttribute('data-icon', 'logos:slack-icon')
  })

  it('applies inline-block class by default', () => {
    render(<IconifyIcon icon="logos:github-icon" />)

    const iconEl = screen.getByTestId('iconify-icon')
    expect(iconEl).toHaveClass('inline-block')
  })

  it('merges custom className with default', () => {
    render(<IconifyIcon icon="logos:google-gmail" className="opacity-80 ml-2" />)

    const iconEl = screen.getByTestId('iconify-icon')
    expect(iconEl).toHaveClass('inline-block')
    expect(iconEl).toHaveClass('opacity-80')
    expect(iconEl).toHaveClass('ml-2')
  })

  it('passes width and height props', () => {
    render(<IconifyIcon icon="logos:notion-icon" width={24} height={24} />)

    const iconEl = screen.getByTestId('iconify-icon')
    expect(iconEl).toHaveStyle({ width: '24px', height: '24px' })
  })

  it('accepts string values for dimensions', () => {
    render(<IconifyIcon icon="logos:linear-icon" width="1.5rem" height="1.5rem" />)

    const iconEl = screen.getByTestId('iconify-icon')
    expect(iconEl).toHaveStyle({ width: '1.5rem', height: '1.5rem' })
  })

  it('sets aria-hidden to true for accessibility', () => {
    render(<IconifyIcon icon="logos:figma" />)

    const iconEl = screen.getByTestId('iconify-icon')
    expect(iconEl).toHaveAttribute('aria-hidden', 'true')
  })

  it('renders different icon names correctly', () => {
    const icons = [
      'logos:slack-icon',
      'logos:google-gmail',
      'logos:github-icon',
      'logos:notion-icon',
      'logos:linear-icon',
      'logos:jira',
      'logos:figma',
    ]

    icons.forEach((iconName) => {
      const { unmount } = render(<IconifyIcon icon={iconName} />)
      const iconEl = screen.getByTestId('iconify-icon')
      expect(iconEl).toHaveAttribute('data-icon', iconName)
      unmount()
    })
  })
})
