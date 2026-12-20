/**
 * OnboardingTooltip — Floating contextual hint for onboarding.
 *
 * Tests:
 * - Renders text when visible
 * - Hides when visible=false
 * - Calls onDismiss when X button clicked
 * - Has correct styling (dark surface, gold left border)
 * - Has entrance animation class
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { OnboardingTooltip } from '@/components/onboarding/OnboardingTooltip'

describe('OnboardingTooltip', () => {
  it('renders tooltip text when visible', () => {
    render(
      <OnboardingTooltip
        text="Drag to In Progress to start"
        visible={true}
        onDismiss={() => {}}
      />
    )
    expect(screen.getByText('Drag to In Progress to start')).toBeDefined()
  })

  it('does not render when visible is false', () => {
    const { container } = render(
      <OnboardingTooltip
        text="Drag to In Progress to start"
        visible={false}
        onDismiss={() => {}}
      />
    )
    expect(container.innerHTML).toBe('')
  })

  it('calls onDismiss when X button is clicked', () => {
    const onDismiss = vi.fn()
    render(
      <OnboardingTooltip
        text="Drag to In Progress to start"
        visible={true}
        onDismiss={onDismiss}
      />
    )
    const dismissBtn = screen.getByRole('button', { name: /dismiss/i })
    fireEvent.click(dismissBtn)
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('has dark surface background styling', () => {
    const { container } = render(
      <OnboardingTooltip
        text="Test"
        visible={true}
        onDismiss={() => {}}
      />
    )
    const tooltip = container.firstChild as HTMLElement
    expect(tooltip.className).toContain('bg-orion-surface')
  })

  it('has gold left border', () => {
    const { container } = render(
      <OnboardingTooltip
        text="Test"
        visible={true}
        onDismiss={() => {}}
      />
    )
    const tooltip = container.firstChild as HTMLElement
    expect(tooltip.className).toContain('border-l-2')
    expect(tooltip.className).toContain('border-orion-gold')
  })

  it('has entrance animation class', () => {
    const { container } = render(
      <OnboardingTooltip
        text="Test"
        visible={true}
        onDismiss={() => {}}
      />
    )
    const tooltip = container.firstChild as HTMLElement
    expect(tooltip.className).toContain('animate-fade-in')
  })
})
