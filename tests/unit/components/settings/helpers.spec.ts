/**
 * Tests for connected-services/helpers.ts
 * Pure functions for status display, account labeling, toolkit querying, and status dot colors.
 *
 * Covers:
 * - getStatusDisplay: maps ConnectedAccountStatus to label/color/dotColor
 * - getAccountLabel: returns alias or truncated ID
 * - hasActiveAccounts: checks for active non-disabled accounts by toolkit
 * - getToolkitAccounts: filters accounts by toolkit
 * - getServiceStatusDot: returns aggregate status dot class for a toolkit
 */

import { describe, it, expect } from 'vitest'
import type { ConnectedAccountInfo } from '@/lib/ipc/connection-cache'
import {
  getStatusDisplay,
  getAccountLabel,
  hasActiveAccounts,
  getToolkitAccounts,
  getServiceStatusDot,
} from '@/components/settings/connected-services/helpers'

// ============================================================================
// Helpers
// ============================================================================

function makeAccount(overrides: Partial<ConnectedAccountInfo> = {}): ConnectedAccountInfo {
  return {
    id: 'ca_abc123def456',
    toolkit: 'gmail',
    status: 'ACTIVE',
    statusReason: null,
    isDisabled: false,
    accountAlias: null,
    ...overrides,
  }
}

// ============================================================================
// getStatusDisplay
// ============================================================================

describe('getStatusDisplay', () => {
  it('returns Active with success tokens for ACTIVE status', () => {
    const result = getStatusDisplay(makeAccount({ status: 'ACTIVE' }))
    expect(result).toEqual({
      label: 'Active',
      color: 'text-orion-success',
      dotColor: 'bg-orion-success',
    })
  })

  it('returns Expired with warning tokens for EXPIRED status', () => {
    const result = getStatusDisplay(makeAccount({ status: 'EXPIRED' }))
    expect(result).toEqual({
      label: 'Expired',
      color: 'text-orion-warning',
      dotColor: 'bg-orion-warning',
    })
  })

  it('returns Failed with error tokens for FAILED status', () => {
    const result = getStatusDisplay(makeAccount({ status: 'FAILED' }))
    expect(result).toEqual({
      label: 'Failed',
      color: 'text-orion-error',
      dotColor: 'bg-orion-error',
    })
  })

  it('returns title-cased label with muted tokens for INACTIVE status', () => {
    const result = getStatusDisplay(makeAccount({ status: 'INACTIVE' }))
    expect(result).toEqual({
      label: 'Inactive',
      color: 'text-orion-fg-muted',
      dotColor: 'bg-orion-fg-muted/50',
    })
  })

  it('returns title-cased label with muted tokens for INITIATED status', () => {
    const result = getStatusDisplay(makeAccount({ status: 'INITIATED' }))
    expect(result).toEqual({
      label: 'Initiated',
      color: 'text-orion-fg-muted',
      dotColor: 'bg-orion-fg-muted/50',
    })
  })

  it('returns title-cased label with muted tokens for INITIALIZING status', () => {
    const result = getStatusDisplay(makeAccount({ status: 'INITIALIZING' }))
    expect(result).toEqual({
      label: 'Initializing',
      color: 'text-orion-fg-muted',
      dotColor: 'bg-orion-fg-muted/50',
    })
  })

  it('returns Unknown with muted tokens for unrecognized status', () => {
    const result = getStatusDisplay(makeAccount({ status: 'SOMETHING_ELSE' as any }))
    expect(result).toEqual({
      label: 'Unknown',
      color: 'text-orion-fg-muted',
      dotColor: 'bg-orion-fg-muted/50',
    })
  })
})

// ============================================================================
// getAccountLabel
// ============================================================================

describe('getAccountLabel', () => {
  it('returns the accountAlias when present', () => {
    const result = getAccountLabel(makeAccount({ accountAlias: 'user@gmail.com' }))
    expect(result).toBe('user@gmail.com')
  })

  it('returns truncated ID when accountAlias is null', () => {
    const result = getAccountLabel(makeAccount({ id: 'ca_abc123def456', accountAlias: null }))
    expect(result).toBe('Account ca_abc12...')
  })

  it('truncates long IDs to first 8 characters', () => {
    const result = getAccountLabel(makeAccount({ id: 'abcdefghijklmnop', accountAlias: null }))
    expect(result).toBe('Account abcdefgh...')
  })

  it('handles short IDs gracefully', () => {
    const result = getAccountLabel(makeAccount({ id: 'abc', accountAlias: null }))
    expect(result).toBe('Account abc...')
  })
})

// ============================================================================
// hasActiveAccounts
// ============================================================================

describe('hasActiveAccounts', () => {
  it('returns true when toolkit has an active non-disabled account', () => {
    const accounts = [makeAccount({ toolkit: 'gmail', status: 'ACTIVE', isDisabled: false })]
    expect(hasActiveAccounts(accounts, 'gmail')).toBe(true)
  })

  it('returns false when toolkit has no accounts', () => {
    expect(hasActiveAccounts([], 'gmail')).toBe(false)
  })

  it('returns false when toolkit account is disabled', () => {
    const accounts = [makeAccount({ toolkit: 'gmail', status: 'ACTIVE', isDisabled: true })]
    expect(hasActiveAccounts(accounts, 'gmail')).toBe(false)
  })

  it('returns false when toolkit account is not ACTIVE', () => {
    const accounts = [makeAccount({ toolkit: 'gmail', status: 'EXPIRED', isDisabled: false })]
    expect(hasActiveAccounts(accounts, 'gmail')).toBe(false)
  })

  it('returns false for a different toolkit', () => {
    const accounts = [makeAccount({ toolkit: 'slack', status: 'ACTIVE', isDisabled: false })]
    expect(hasActiveAccounts(accounts, 'gmail')).toBe(false)
  })

  it('returns true if at least one account is active among multiple', () => {
    const accounts = [
      makeAccount({ id: '1', toolkit: 'gmail', status: 'EXPIRED', isDisabled: false }),
      makeAccount({ id: '2', toolkit: 'gmail', status: 'ACTIVE', isDisabled: false }),
    ]
    expect(hasActiveAccounts(accounts, 'gmail')).toBe(true)
  })
})

// ============================================================================
// getToolkitAccounts
// ============================================================================

describe('getToolkitAccounts', () => {
  it('returns all accounts matching the toolkit', () => {
    const accounts = [
      makeAccount({ id: '1', toolkit: 'gmail' }),
      makeAccount({ id: '2', toolkit: 'slack' }),
      makeAccount({ id: '3', toolkit: 'gmail' }),
    ]
    const result = getToolkitAccounts(accounts, 'gmail')
    expect(result).toHaveLength(2)
    expect(result.map(a => a.id)).toEqual(['1', '3'])
  })

  it('returns empty array when no accounts match', () => {
    const accounts = [makeAccount({ toolkit: 'slack' })]
    expect(getToolkitAccounts(accounts, 'gmail')).toEqual([])
  })

  it('returns empty array for empty accounts list', () => {
    expect(getToolkitAccounts([], 'gmail')).toEqual([])
  })
})

// ============================================================================
// getServiceStatusDot
// ============================================================================

describe('getServiceStatusDot', () => {
  it('returns empty string when toolkit has no accounts', () => {
    expect(getServiceStatusDot([], 'gmail')).toBe('')
  })

  it('returns success dot for active non-disabled account', () => {
    const accounts = [makeAccount({ toolkit: 'gmail', status: 'ACTIVE', isDisabled: false })]
    expect(getServiceStatusDot(accounts, 'gmail')).toBe('bg-orion-success')
  })

  it('returns warning dot when has expired account but no active', () => {
    const accounts = [makeAccount({ toolkit: 'gmail', status: 'EXPIRED', isDisabled: false })]
    expect(getServiceStatusDot(accounts, 'gmail')).toBe('bg-orion-warning')
  })

  it('returns error dot when has failed account but no active or expired', () => {
    const accounts = [makeAccount({ toolkit: 'gmail', status: 'FAILED', isDisabled: false })]
    expect(getServiceStatusDot(accounts, 'gmail')).toBe('bg-orion-error')
  })

  it('returns muted dot for inactive-only accounts', () => {
    const accounts = [makeAccount({ toolkit: 'gmail', status: 'INACTIVE', isDisabled: false })]
    expect(getServiceStatusDot(accounts, 'gmail')).toBe('bg-orion-fg-muted/50')
  })

  it('prioritizes active over expired and failed', () => {
    const accounts = [
      makeAccount({ id: '1', toolkit: 'gmail', status: 'FAILED', isDisabled: false }),
      makeAccount({ id: '2', toolkit: 'gmail', status: 'EXPIRED', isDisabled: false }),
      makeAccount({ id: '3', toolkit: 'gmail', status: 'ACTIVE', isDisabled: false }),
    ]
    expect(getServiceStatusDot(accounts, 'gmail')).toBe('bg-orion-success')
  })

  it('treats disabled active accounts as non-active', () => {
    const accounts = [makeAccount({ toolkit: 'gmail', status: 'ACTIVE', isDisabled: true })]
    // Active but disabled does not match the ACTIVE check, falls through
    expect(getServiceStatusDot(accounts, 'gmail')).toBe('bg-orion-fg-muted/50')
  })

  it('prioritizes expired over failed when no active account', () => {
    const accounts = [
      makeAccount({ id: '1', toolkit: 'gmail', status: 'FAILED', isDisabled: false }),
      makeAccount({ id: '2', toolkit: 'gmail', status: 'EXPIRED', isDisabled: false }),
    ]
    expect(getServiceStatusDot(accounts, 'gmail')).toBe('bg-orion-warning')
  })

  it('only considers accounts for the specified toolkit', () => {
    const accounts = [
      makeAccount({ id: '1', toolkit: 'slack', status: 'ACTIVE', isDisabled: false }),
      makeAccount({ id: '2', toolkit: 'gmail', status: 'FAILED', isDisabled: false }),
    ]
    expect(getServiceStatusDot(accounts, 'gmail')).toBe('bg-orion-error')
    expect(getServiceStatusDot(accounts, 'slack')).toBe('bg-orion-success')
  })
})
