/**
 * ContextUsageBar Component Tests
 * Phase 2.5D: Context Usage Bar with Rich Tooltip
 *
 * Test IDs: CTX-BAR-001 through CTX-BAR-017
 *
 * Tests the thin progress bar that shows context window usage
 * based on inputTokens from the COMPLETE event, plus rich tooltip content.
 *
 * Tooltip CONTENT is tested via the exported TooltipBody component
 * (Radix Portal behavior is Radix's responsibility, not ours).
 */

import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { ContextUsageBar, TooltipBody, type ContextTokenBreakdown } from '@/components/chat/ContextUsageBar'

const sampleBreakdown: ContextTokenBreakdown = {
  cacheReadTokens: 80000,
  cacheCreationTokens: 15000,
  uncachedInputTokens: 5000,
  outputTokens: 1200,
  costUsd: 0.03,
  model: 'claude-sonnet-4-5-20250929',
  systemPromptTokensEstimate: 18000,
}

describe('ContextUsageBar Component', () => {
  describe('Visibility', () => {
    it('CTX-BAR-001: should not render when inputTokens is 0', () => {
      const { container } = render(<ContextUsageBar inputTokens={0} />)
      expect(container.firstChild).toBeNull()
    })

    it('CTX-BAR-002: should render when inputTokens is greater than 0', () => {
      render(<ContextUsageBar inputTokens={50000} />)
      expect(screen.getByText('25%')).toBeInTheDocument()
    })
  })

  describe('Percentage calculation', () => {
    it('CTX-BAR-003: should calculate percentage based on 200k context limit', () => {
      render(<ContextUsageBar inputTokens={100000} />)
      expect(screen.getByText('50%')).toBeInTheDocument()
    })

    it('CTX-BAR-004: should cap percentage at 100%', () => {
      render(<ContextUsageBar inputTokens={250000} />)
      expect(screen.getByText('100%')).toBeInTheDocument()
    })
  })

  describe('Color thresholds', () => {
    it('CTX-BAR-005: should show green (emerald) bar when under 75%', () => {
      const { container } = render(<ContextUsageBar inputTokens={100000} />)
      const bar = container.querySelector('[style]')
      expect(bar).toHaveClass('bg-orion-success')
      expect(bar).not.toHaveClass('bg-orion-warning')
      expect(bar).not.toHaveClass('bg-orion-error')
    })

    it('CTX-BAR-006: should show amber bar when between 75% and 90%', () => {
      const { container } = render(<ContextUsageBar inputTokens={160000} />)
      const bar = container.querySelector('[style]')
      expect(bar).toHaveClass('bg-orion-warning')
      expect(bar).not.toHaveClass('bg-orion-success')
      expect(bar).not.toHaveClass('bg-orion-error')
    })

    it('CTX-BAR-007: should show red bar when over 90%', () => {
      const { container } = render(<ContextUsageBar inputTokens={190000} />)
      const bar = container.querySelector('[style]')
      expect(bar).toHaveClass('bg-orion-error')
      expect(bar).not.toHaveClass('bg-orion-success')
      expect(bar).not.toHaveClass('bg-orion-warning')
    })
  })

  describe('Text color thresholds', () => {
    it('CTX-BAR-008: should show warning text color when amber', () => {
      render(<ContextUsageBar inputTokens={160000} />)
      const label = screen.getByText('80%')
      expect(label).toHaveClass('text-orion-warning')
    })

    it('CTX-BAR-009: should show critical text color when red', () => {
      render(<ContextUsageBar inputTokens={190000} />)
      const label = screen.getByText('95%')
      expect(label).toHaveClass('text-orion-error')
    })

    it('CTX-BAR-010: should not have warning text color when green', () => {
      render(<ContextUsageBar inputTokens={100000} />)
      const label = screen.getByText('50%')
      expect(label).not.toHaveClass('text-orion-warning')
      expect(label).not.toHaveClass('text-orion-error')
    })
  })

  describe('Bar width', () => {
    it('CTX-BAR-011: should set bar width style to match percentage', () => {
      const { container } = render(<ContextUsageBar inputTokens={100000} />)
      const bar = container.querySelector('[style]')
      expect(bar).toHaveStyle({ width: '50%' })
    })
  })

  describe('Tooltip structure', () => {
    it('CTX-BAR-012: bar should be wrapped in tooltip trigger', () => {
      const { container } = render(<ContextUsageBar inputTokens={100000} breakdown={sampleBreakdown} />)
      // Radix TooltipTrigger adds data-state attribute
      const trigger = container.querySelector('[data-state]')
      expect(trigger).toBeInTheDocument()
    })
  })
})

describe('TooltipBody (direct render)', () => {
  it('CTX-BAR-013: should show context window header with total', () => {
    render(<TooltipBody inputTokens={100000} breakdown={sampleBreakdown} />)
    expect(screen.getByText('Context window')).toBeInTheDocument()
    // Header shows "100.0k / 200.0k" — use getAllByText since 100.0k also appears in free space
    expect(screen.getAllByText(/100\.0k/).length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText(/200\.0k/)).toBeInTheDocument()
  })

  it('CTX-BAR-014: should show per-category breakdown rows when data available', () => {
    render(<TooltipBody inputTokens={100000} breakdown={sampleBreakdown} />)
    expect(screen.getByText('System prompt')).toBeInTheDocument()
    expect(screen.getByText('Messages')).toBeInTheDocument()
    // v3 redesign renamed the output row label 'Output tokens' → 'Output'.
    expect(screen.getByText('Output')).toBeInTheDocument()
  })

  it('CTX-BAR-015: should show only total + free space when no breakdown', () => {
    render(<TooltipBody inputTokens={100000} breakdown={null} />)
    expect(screen.getByText('Context window')).toBeInTheDocument()
    expect(screen.getByText('Free space')).toBeInTheDocument()
    // No breakdown rows
    expect(screen.queryByText('System prompt')).not.toBeInTheDocument()
    expect(screen.queryByText('Turn cost')).not.toBeInTheDocument()
  })

  it('CTX-BAR-016: should show turn cost when breakdown available', () => {
    render(<TooltipBody inputTokens={100000} breakdown={sampleBreakdown} />)
    expect(screen.getByText('Turn cost')).toBeInTheDocument()
    expect(screen.getByText('$0.03')).toBeInTheDocument()
  })

  it('CTX-BAR-017: should format token counts in k format', () => {
    render(<TooltipBody inputTokens={100000} breakdown={sampleBreakdown} />)
    // 18000 system prompt → "18.0k"
    expect(screen.getByText(/18\.0k/)).toBeInTheDocument()
    // 1200 output → "1.2k"
    expect(screen.getByText(/1\.2k/)).toBeInTheDocument()
  })

  it('CTX-BAR-018: should show free space row', () => {
    render(<TooltipBody inputTokens={100000} breakdown={sampleBreakdown} />)
    expect(screen.getByText('Free space')).toBeInTheDocument()
    // Free space row should contain "50.0%"
    expect(screen.getByText(/50\.0%/)).toBeInTheDocument()
  })

  it('CTX-BAR-019: should show <$0.01 for very small costs', () => {
    const cheapBreakdown: ContextTokenBreakdown = {
      ...sampleBreakdown,
      costUsd: 0.001,
    }
    render(<TooltipBody inputTokens={100000} breakdown={cheapBreakdown} />)
    expect(screen.getByText('<$0.01')).toBeInTheDocument()
  })

  it('CTX-BAR-020: v3 redesign drops the legacy category header, rows render directly', () => {
    // The 'Estimated usage by category' section header was removed in the v3
    // tooltip redesign; the breakdown rows now render directly under the
    // model/context header. Assert the legacy header is gone AND rows still show.
    render(<TooltipBody inputTokens={100000} breakdown={sampleBreakdown} />)
    expect(screen.queryByText('Estimated usage by category')).not.toBeInTheDocument()
    expect(screen.getByText('Messages')).toBeInTheDocument()
  })

  it('CTX-BAR-021: should show model name when available', () => {
    render(<TooltipBody inputTokens={100000} breakdown={sampleBreakdown} />)
    // claude-sonnet-4-5-20250929 → displayed as "claude-sonnet-4-5" (date stripped)
    expect(screen.getByText('claude-sonnet-4-5')).toBeInTheDocument()
  })

  it('CTX-BAR-022: should not show model when null', () => {
    const noModelBreakdown: ContextTokenBreakdown = {
      ...sampleBreakdown,
      model: null,
    }
    render(<TooltipBody inputTokens={100000} breakdown={noModelBreakdown} />)
    expect(screen.queryByText(/claude/)).not.toBeInTheDocument()
  })
})
