/**
 * WidgetErrorBoundary Tests
 *
 * Tests for the React error boundary that wraps inline widgets,
 * falling back to a lightweight "Widget rendering failed" message when rendering fails.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import React from 'react'

import { WidgetErrorBoundary } from '@/components/chat/WidgetErrorBoundary'

function ThrowingChild({ shouldThrow }: { shouldThrow: boolean }) {
  if (shouldThrow) {
    throw new Error('Widget render failed')
  }
  return <div data-testid="child-content">Working child</div>
}

describe('WidgetErrorBoundary', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('renders children when no error occurs', () => {
    render(
      <WidgetErrorBoundary fallback={<div>Fallback</div>}>
        <ThrowingChild shouldThrow={false} />
      </WidgetErrorBoundary>,
    )

    expect(screen.getByTestId('child-content')).toBeInTheDocument()
    expect(screen.queryByText('Fallback')).not.toBeInTheDocument()
  })

  it('renders fallback when child throws', () => {
    // Suppress React error boundary console noise
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    render(
      <WidgetErrorBoundary fallback={<div data-testid="fallback">Fallback card</div>}>
        <ThrowingChild shouldThrow={true} />
      </WidgetErrorBoundary>,
    )

    expect(screen.getByTestId('fallback')).toBeInTheDocument()
    expect(screen.queryByTestId('child-content')).not.toBeInTheDocument()

    consoleSpy.mockRestore()
  })

  it('logs warning via console.warn on catch', () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    render(
      <WidgetErrorBoundary fallback={<div>Fallback</div>}>
        <ThrowingChild shouldThrow={true} />
      </WidgetErrorBoundary>,
    )

    expect(warnSpy).toHaveBeenCalledWith(
      '[WidgetErrorBoundary] Render failed:',
      'Widget render failed',
    )

    consoleSpy.mockRestore()
    warnSpy.mockRestore()
  })
})
