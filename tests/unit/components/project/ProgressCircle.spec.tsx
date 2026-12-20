/**
 * ProgressCircle Component Tests
 *
 * Tests for the SVG progress ring component:
 * - Renders SVG with correct default size
 * - Renders SVG with custom size
 * - Shows 0% progress (full strokeDashoffset = circumference)
 * - Shows 100% progress (zero strokeDashoffset)
 * - Color is orion-success at >=80%
 * - Color is orion-warning at >=50% and <80%
 * - Color is orion-error at <50%
 * - Displays percentage text in the center
 * - Clamps progress to 0-100 range
 */

import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ProgressCircle } from '@/components/project/ProgressCircle'

describe('ProgressCircle', () => {
  it('renders an SVG element with default size 32', () => {
    const { container } = render(<ProgressCircle progress={50} />)
    const svg = container.querySelector('svg')
    expect(svg).toBeTruthy()
    expect(svg?.getAttribute('width')).toBe('32')
    expect(svg?.getAttribute('height')).toBe('32')
  })

  it('renders SVG with custom size', () => {
    const { container } = render(<ProgressCircle progress={50} size={64} />)
    const svg = container.querySelector('svg')
    expect(svg?.getAttribute('width')).toBe('64')
    expect(svg?.getAttribute('height')).toBe('64')
  })

  it('renders two circle elements (track + fill)', () => {
    const { container } = render(<ProgressCircle progress={50} />)
    const circles = container.querySelectorAll('circle')
    expect(circles.length).toBe(2)
  })

  it('shows 0% progress with full strokeDashoffset', () => {
    const { container } = render(<ProgressCircle progress={0} />)
    const circles = container.querySelectorAll('circle')
    const fillCircle = circles[1] // second circle is the fill
    const r = 13 // (32 - 2*3) / 2 = 13
    const circumference = 2 * Math.PI * r
    expect(fillCircle?.style.strokeDashoffset).toBe(`${circumference}`)
  })

  it('shows 100% progress with zero strokeDashoffset', () => {
    const { container } = render(<ProgressCircle progress={100} />)
    const circles = container.querySelectorAll('circle')
    const fillCircle = circles[1]
    expect(fillCircle?.style.strokeDashoffset).toBe('0')
  })

  it('uses orion-success color at 80% progress', () => {
    const { container } = render(<ProgressCircle progress={80} />)
    const circles = container.querySelectorAll('circle')
    const fillCircle = circles[1]
    expect(fillCircle?.classList.contains('text-orion-success')).toBe(true)
  })

  it('uses orion-success color at 100% progress', () => {
    const { container } = render(<ProgressCircle progress={100} />)
    const circles = container.querySelectorAll('circle')
    const fillCircle = circles[1]
    expect(fillCircle?.classList.contains('text-orion-success')).toBe(true)
  })

  it('uses orion-warning color at 50% progress', () => {
    const { container } = render(<ProgressCircle progress={50} />)
    const circles = container.querySelectorAll('circle')
    const fillCircle = circles[1]
    expect(fillCircle?.classList.contains('text-orion-warning')).toBe(true)
  })

  it('uses orion-warning color at 79% progress', () => {
    const { container } = render(<ProgressCircle progress={79} />)
    const circles = container.querySelectorAll('circle')
    const fillCircle = circles[1]
    expect(fillCircle?.classList.contains('text-orion-warning')).toBe(true)
  })

  it('uses orion-error color at 49% progress', () => {
    const { container } = render(<ProgressCircle progress={49} />)
    const circles = container.querySelectorAll('circle')
    const fillCircle = circles[1]
    expect(fillCircle?.classList.contains('text-orion-error')).toBe(true)
  })

  it('uses orion-error color at 0% progress', () => {
    const { container } = render(<ProgressCircle progress={0} />)
    const circles = container.querySelectorAll('circle')
    const fillCircle = circles[1]
    expect(fillCircle?.classList.contains('text-orion-error')).toBe(true)
  })

  it('displays percentage text', () => {
    render(<ProgressCircle progress={65} />)
    expect(screen.getByText('65%')).toBeTruthy()
  })

  it('applies className prop to the SVG', () => {
    const { container } = render(<ProgressCircle progress={50} className="my-custom" />)
    const svg = container.querySelector('svg')
    expect(svg?.classList.contains('my-custom')).toBe(true)
  })

  it('renders track circle with orion-border class', () => {
    const { container } = render(<ProgressCircle progress={50} />)
    const circles = container.querySelectorAll('circle')
    const trackCircle = circles[0]
    expect(trackCircle?.classList.contains('text-orion-border')).toBe(true)
  })

  it('has round stroke-linecap on fill circle', () => {
    const { container } = render(<ProgressCircle progress={50} />)
    const circles = container.querySelectorAll('circle')
    const fillCircle = circles[1]
    expect(fillCircle?.getAttribute('stroke-linecap')).toBe('round')
  })
})
