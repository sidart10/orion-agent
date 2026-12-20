/**
 * Tests for ExtraUsageSection
 * Billing — Extra usage toggle, confirmation modal, and spending progress bar.
 *
 * Covers:
 * - Basic rendering (toggle, description)
 * - Confirmation modal on toggle ON
 * - Confirmation modal on toggle OFF
 * - Modal cancel does not call onSave
 * - Modal confirm calls onSave with correct args
 * - Spending progress bar visibility when enabled + limit > 0
 * - Progress bar color (gold < 80%, warning >= 80%)
 * - Warning banner when reload_failures >= 3
 * - No payment method warning
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import type { ExtraUsageSettings, UsageBalance } from '@/lib/ipc/billing'
import { ExtraUsageSection } from '@/components/settings/ExtraUsageSection'

// =============================================================================
// Test Data
// =============================================================================

const defaultBalance: UsageBalance = {
  creditsRemaining: 3000,
  creditsIncluded: 5000,
  creditsUsed: 2000,
  costUsd: 20.0,
  isOverage: false,
  overageCredits: 0,
  overageCostUsd: 0,
}

function makeExtraUsage(overrides: Partial<ExtraUsageSettings> = {}): ExtraUsageSettings {
  return {
    extra_usage_enabled: false,
    auto_reload_threshold: 500,
    auto_reload_amount: 2500,
    monthly_spend_limit: 10000,
    monthly_reload_total: 0,
    reload_failures: 0,
    has_payment_method: true,
    ...overrides,
  }
}

const defaultProps = {
  balance: defaultBalance,
  isLoading: false,
  onSave: vi.fn().mockResolvedValue(undefined),
  periodEnd: 'Apr 1',
}

// =============================================================================
// Tests
// =============================================================================

describe('ExtraUsageSection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('basic rendering', () => {
    it('renders toggle description', () => {
      render(<ExtraUsageSection extraUsage={makeExtraUsage()} {...defaultProps} />)
      // Disabled-state description copy.
      expect(screen.getByText(/Turn on to keep using Orion/)).toBeInTheDocument()
    })

    it('renders loading state when extraUsage is null', () => {
      render(<ExtraUsageSection extraUsage={null} {...defaultProps} />)
      expect(screen.getByText('Loading extra usage settings...')).toBeInTheDocument()
    })

    it('renders toggle button', () => {
      render(<ExtraUsageSection extraUsage={makeExtraUsage()} {...defaultProps} />)
      expect(screen.getByLabelText('Toggle extra usage')).toBeInTheDocument()
    })
  })

  describe('confirmation modal', () => {
    // Turning ON no longer shows a simple "Turn on extra usage?" confirmation.
    // It opens the AutoReloadModal setup flow (enableOnSave=true) so the user
    // picks the reload amount + spend limit before extra usage is enabled.
    it('opens the AutoReloadModal setup flow when toggling ON', async () => {
      const user = userEvent.setup()
      render(<ExtraUsageSection extraUsage={makeExtraUsage({ extra_usage_enabled: false })} {...defaultProps} />)

      await user.click(screen.getByLabelText('Toggle extra usage'))

      expect(screen.getByText('Set Up Auto-Reload')).toBeInTheDocument()
      expect(screen.getByText(/Configure how Orion automatically tops up/)).toBeInTheDocument()
    })

    it('shows confirmation modal when toggling OFF', async () => {
      const user = userEvent.setup()
      render(<ExtraUsageSection extraUsage={makeExtraUsage({ extra_usage_enabled: true })} {...defaultProps} />)

      await user.click(screen.getByLabelText('Toggle extra usage'))

      expect(screen.getByText('Turn off extra usage?')).toBeInTheDocument()
      expect(screen.getByText(/Orion will stop when your included credits/)).toBeInTheDocument()
    })

    it('does not call onSave when the setup modal is cancelled (turning ON)', async () => {
      const user = userEvent.setup()
      const onSave = vi.fn()
      render(<ExtraUsageSection extraUsage={makeExtraUsage({ extra_usage_enabled: false })} {...defaultProps} onSave={onSave} />)

      await user.click(screen.getByLabelText('Toggle extra usage'))
      expect(screen.getByText('Set Up Auto-Reload')).toBeInTheDocument()

      await user.click(screen.getByText('Cancel'))

      expect(onSave).not.toHaveBeenCalled()
      expect(screen.queryByText('Set Up Auto-Reload')).not.toBeInTheDocument()
    })

    it('does not call onSave when the turn-off modal is cancelled', async () => {
      const user = userEvent.setup()
      const onSave = vi.fn()
      render(<ExtraUsageSection extraUsage={makeExtraUsage({ extra_usage_enabled: true })} {...defaultProps} onSave={onSave} />)

      await user.click(screen.getByLabelText('Toggle extra usage'))
      expect(screen.getByText('Turn off extra usage?')).toBeInTheDocument()

      await user.click(screen.getByText('Cancel'))

      expect(onSave).not.toHaveBeenCalled()
      expect(screen.queryByText('Turn off extra usage?')).not.toBeInTheDocument()
    })

    it('calls onSave with enabled:true when confirming the setup modal (turning ON)', async () => {
      const user = userEvent.setup()
      const onSave = vi.fn().mockResolvedValue(undefined)
      render(<ExtraUsageSection extraUsage={makeExtraUsage({ extra_usage_enabled: false })} {...defaultProps} onSave={onSave} />)

      await user.click(screen.getByLabelText('Toggle extra usage'))
      // makeExtraUsage() defaults: auto_reload_amount 2500 credits ($25),
      // monthly_spend_limit 10000 cents ($100) — both valid backend values.
      await user.click(screen.getByText('Turn On'))

      expect(onSave).toHaveBeenCalledWith(
        expect.objectContaining({ enabled: true })
      )
    })

    it('calls onSave when confirm button is clicked (turning OFF)', async () => {
      const user = userEvent.setup()
      const onSave = vi.fn().mockResolvedValue(undefined)
      render(<ExtraUsageSection extraUsage={makeExtraUsage({ extra_usage_enabled: true })} {...defaultProps} onSave={onSave} />)

      await user.click(screen.getByLabelText('Toggle extra usage'))
      await user.click(screen.getByText('Turn off'))

      expect(onSave).toHaveBeenCalledWith({ enabled: false })
    })

    it('closes the setup modal after confirmation', async () => {
      const user = userEvent.setup()
      render(<ExtraUsageSection extraUsage={makeExtraUsage({ extra_usage_enabled: false })} {...defaultProps} />)

      await user.click(screen.getByLabelText('Toggle extra usage'))
      expect(screen.getByText('Set Up Auto-Reload')).toBeInTheDocument()

      await user.click(screen.getByText('Turn On'))

      await waitFor(() => {
        expect(screen.queryByText('Set Up Auto-Reload')).not.toBeInTheDocument()
      })
    })
  })

  describe('spending progress bar', () => {
    it('shows progress bar when enabled and limit > 0', () => {
      const { container } = render(
        <ExtraUsageSection
          extraUsage={makeExtraUsage({
            extra_usage_enabled: true,
            monthly_spend_limit: 10000,
            monthly_reload_total: 3000,
          })}
          {...defaultProps}
        />
      )

      expect(screen.getByText(/reloaded this period/)).toBeInTheDocument()
      expect(screen.getByText('$100 limit')).toBeInTheDocument()
    })

    it('does not show progress bar when limit is -1 (unlimited)', () => {
      render(
        <ExtraUsageSection
          extraUsage={makeExtraUsage({
            extra_usage_enabled: true,
            monthly_spend_limit: -1,
            monthly_reload_total: 3000,
          })}
          {...defaultProps}
        />
      )

      expect(screen.queryByText(/reloaded this period/)).not.toBeInTheDocument()
    })

    it('shows warning color when spend > 80% of limit', () => {
      const { container } = render(
        <ExtraUsageSection
          extraUsage={makeExtraUsage({
            extra_usage_enabled: true,
            monthly_spend_limit: 10000,
            monthly_reload_total: 8500, // 85%
          })}
          {...defaultProps}
        />
      )

      // The progress bar inner div should have warning color
      const progressBar = container.querySelector('[style*="width"]')
      expect(progressBar?.className).toContain('bg-orion-warning')
    })

    it('shows gold color when spend < 80% of limit', () => {
      const { container } = render(
        <ExtraUsageSection
          extraUsage={makeExtraUsage({
            extra_usage_enabled: true,
            monthly_spend_limit: 10000,
            monthly_reload_total: 3000, // 30%
          })}
          {...defaultProps}
        />
      )

      const progressBar = container.querySelector('[style*="width"]')
      expect(progressBar?.className).toContain('bg-orion-gold')
    })
  })

  describe('warning banners', () => {
    it('shows reload failure warning when failures >= 3', () => {
      render(
        <ExtraUsageSection
          extraUsage={makeExtraUsage({ reload_failures: 3 })}
          {...defaultProps}
        />
      )

      expect(screen.getByText(/Auto-reload is paused/)).toBeInTheDocument()
    })

    it('shows no payment method warning', () => {
      render(
        <ExtraUsageSection
          extraUsage={makeExtraUsage({ has_payment_method: false })}
          {...defaultProps}
        />
      )

      expect(screen.getByText(/No payment method on file/)).toBeInTheDocument()
    })
  })
})
