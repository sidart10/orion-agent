/**
 * Phase 2: CompactBoundaryToast Component Tests
 *
 * Tests for:
 * - Renders nothing when lastCompactBoundary is null
 * - Shows toast when lastCompactBoundary is set
 * - Displays token count correctly
 * - Auto-hides after 5 seconds
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act } from '@testing-library/react'
import { CompactBoundaryToast } from '@/components/chat/CompactBoundaryToast'

describe('CompactBoundaryToast', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('CBT-001: renders nothing when lastCompactBoundary is null', () => {
    const { container } = render(
      <CompactBoundaryToast lastCompactBoundary={null} />
    )
    expect(container.innerHTML).toBe('')
  })

  it('CBT-002: shows toast when lastCompactBoundary is set', () => {
    render(
      <CompactBoundaryToast
        lastCompactBoundary={{
          preTokens: 120000,
          trigger: 'auto',
          timestamp: Date.now(),
        }}
      />
    )

    expect(screen.getByText('Context compacted')).toBeTruthy()
    expect(screen.getByText(/120k tokens/)).toBeTruthy()
  })

  it('CBT-003: displays rounded token count in thousands', () => {
    render(
      <CompactBoundaryToast
        lastCompactBoundary={{
          preTokens: 95500,
          trigger: 'manual',
          timestamp: Date.now(),
        }}
      />
    )

    // 95500 / 1000 = 95.5, Math.round = 96
    expect(screen.getByText(/96k tokens/)).toBeTruthy()
  })

  it('CBT-004: auto-hides after 5 seconds', () => {
    const { container } = render(
      <CompactBoundaryToast
        lastCompactBoundary={{
          preTokens: 120000,
          trigger: 'auto',
          timestamp: Date.now(),
        }}
      />
    )

    // Should be visible initially
    expect(screen.getByText('Context compacted')).toBeTruthy()

    // Advance past 5 seconds
    act(() => {
      vi.advanceTimersByTime(5100)
    })

    // Should be hidden now
    expect(container.innerHTML).toBe('')
  })
})
