import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { OrionLogo } from '@/components/ui'

describe('OrionLogo', () => {
  it('renders with default size and accessible label', () => {
    render(<OrionLogo />)
    const svg = screen.getByRole('img', { name: 'Orion Butler logo' })
    expect(svg).toBeInTheDocument()
    expect(svg).toHaveAttribute('width', '32')
    expect(svg).toHaveAttribute('height', '32')
  })

  it('scales via size prop', () => {
    render(<OrionLogo size={64} />)
    const svg = screen.getByRole('img')
    expect(svg).toHaveAttribute('width', '64')
    expect(svg).toHaveAttribute('height', '64')
  })

  it('applies custom className', () => {
    render(<OrionLogo className="my-custom-class" />)
    const svg = screen.getByRole('img')
    expect(svg).toHaveClass('my-custom-class')
  })

  it('supports custom aria-label', () => {
    render(<OrionLogo aria-label="Custom logo label" />)
    const svg = screen.getByRole('img', { name: 'Custom logo label' })
    expect(svg).toBeInTheDocument()
  })

  describe('variants', () => {
    it('gold-on-dark renders background rect', () => {
      const { container } = render(<OrionLogo variant="gold-on-dark" />)
      const rect = container.querySelector('rect')
      expect(rect).toBeInTheDocument()
      expect(rect).toHaveAttribute('fill', '#1A1A1A')
    })

    it('gold-on-transparent does not render background rect', () => {
      const { container } = render(<OrionLogo variant="gold-on-transparent" />)
      const rect = container.querySelector('rect')
      expect(rect).not.toBeInTheDocument()
    })

    it('monochrome uses currentColor for fill', () => {
      const { container } = render(<OrionLogo variant="monochrome" />)
      const path = container.querySelector('path')
      expect(path).toHaveAttribute('fill', 'currentColor')
      // No background rect
      const rect = container.querySelector('rect')
      expect(rect).not.toBeInTheDocument()
    })
  })

  it('renders constellation dots as circle elements', () => {
    const { container } = render(<OrionLogo />)
    const circles = container.querySelectorAll('circle')
    // 11 constellation dots
    expect(circles.length).toBe(11)
  })

  it('has viewBox of 200x200', () => {
    render(<OrionLogo />)
    const svg = screen.getByRole('img')
    expect(svg).toHaveAttribute('viewBox', '0 0 200 200')
  })
})
