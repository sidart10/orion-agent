/**
 * ModelBadge Component Unit Tests
 *
 * Tests for rendering, provider variant mapping, abbreviation,
 * aria-label, and title attributes.
 */

import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ModelBadge } from '@/components/session/ModelBadge'

describe('ModelBadge', () => {
  // ===========================================================================
  // Basic Rendering
  // ===========================================================================

  it('renders the abbreviated model name from modelName prop', () => {
    render(<ModelBadge provider="google" modelId="gemini-2.5-flash" modelName="Flash" />)
    expect(screen.getByText('Flash')).toBeInTheDocument()
  })

  it('falls back to abbreviateModelName(modelId) when modelName is omitted', () => {
    render(<ModelBadge provider="openai" modelId="gpt-4o" />)
    // abbreviateModelName('gpt-4o') -> 'Gpt 4o'
    expect(screen.getByText('Gpt 4o')).toBeInTheDocument()
  })

  it('truncates long modelName to 14 chars + "."', () => {
    // 'Extremely Long Model Name' is 25 chars, > 16 -> sliced to 14 + '.'
    render(
      <ModelBadge
        provider="google"
        modelId="test"
        modelName="Extremely Long Model Name"
      />
    )
    const badge = screen.getByTitle('google/test')
    expect(badge.textContent).toBe('Extremely Long.')
  })

  it('does not truncate modelName at exactly 16 characters', () => {
    // '1234567890123456' = exactly 16 chars
    render(
      <ModelBadge
        provider="google"
        modelId="test"
        modelName="1234567890123456"
      />
    )
    const badge = screen.getByTitle('google/test')
    expect(badge.textContent).toBe('1234567890123456')
  })

  // ===========================================================================
  // Accessibility Attributes
  // ===========================================================================

  it('has aria-label with provider and modelId', () => {
    render(<ModelBadge provider="anthropic" modelId="claude-sonnet-4-20250514" />)
    const badge = screen.getByLabelText('Active model: anthropic/claude-sonnet-4-20250514')
    expect(badge).toBeInTheDocument()
  })

  it('has title with provider/modelId', () => {
    render(<ModelBadge provider="openai" modelId="gpt-4o" />)
    const badge = screen.getByTitle('openai/gpt-4o')
    expect(badge).toBeInTheDocument()
  })

  // ===========================================================================
  // Provider Variant
  // ===========================================================================

  it('applies gold variant for anthropic provider', () => {
    render(<ModelBadge provider="anthropic" modelId="claude-sonnet-4-20250514" />)
    const badge = screen.getByLabelText('Active model: anthropic/claude-sonnet-4-20250514')
    // gold variant: bg-orion-gold/20 text-orion-gold
    expect(badge.className).toContain('bg-orion-gold/20')
  })

  it('applies info variant for google provider', () => {
    render(<ModelBadge provider="google" modelId="gemini-2.5-flash" />)
    const badge = screen.getByLabelText('Active model: google/gemini-2.5-flash')
    expect(badge.className).toContain('bg-orion-info/20')
  })

  it('applies muted variant for openai provider', () => {
    render(<ModelBadge provider="openai" modelId="gpt-4o" />)
    const badge = screen.getByLabelText('Active model: openai/gpt-4o')
    expect(badge.className).toContain('bg-orion-surface')
  })

  it('applies outline variant for unknown providers', () => {
    render(<ModelBadge provider="unknown-provider" modelId="some-model" />)
    const badge = screen.getByLabelText('Active model: unknown-provider/some-model')
    expect(badge.className).toContain('border-orion-border')
  })

  // ===========================================================================
  // Custom className
  // ===========================================================================

  it('merges custom className', () => {
    render(
      <ModelBadge
        provider="google"
        modelId="gemini-2.5-flash"
        className="custom-class"
      />
    )
    const badge = screen.getByLabelText('Active model: google/gemini-2.5-flash')
    expect(badge.className).toContain('custom-class')
  })
})
