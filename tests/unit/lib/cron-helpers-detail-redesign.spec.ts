/**
 * Tests for cron-helpers additions: HEALTH_BAR_COLORS and formatCreatedBy
 *
 * Verifies:
 * - HEALTH_BAR_COLORS covers all 5 JobHealthStatus values
 * - formatCreatedBy returns correct display strings
 */

import { describe, it, expect } from 'vitest'
import {
  HEALTH_BAR_COLORS,
  formatCreatedBy,
  type JobHealthStatus,
} from '@/lib/cron-helpers'

describe('HEALTH_BAR_COLORS', () => {
  it('has entries for all 5 JobHealthStatus values', () => {
    const statuses: JobHealthStatus[] = ['healthy', 'warning', 'error', 'disabled', 'running']
    for (const status of statuses) {
      expect(HEALTH_BAR_COLORS[status]).toBeDefined()
      expect(typeof HEALTH_BAR_COLORS[status]).toBe('string')
    }
  })

  it('maps healthy to green', () => {
    expect(HEALTH_BAR_COLORS.healthy).toBe('bg-orion-success')
  })

  it('maps warning to amber', () => {
    expect(HEALTH_BAR_COLORS.warning).toBe('bg-orion-warning')
  })

  it('maps error to red', () => {
    expect(HEALTH_BAR_COLORS.error).toBe('bg-orion-error')
  })

  it('maps disabled to gray', () => {
    expect(HEALTH_BAR_COLORS.disabled).toBe('bg-orion-fg-muted/50')
  })

  it('maps running to blue', () => {
    expect(HEALTH_BAR_COLORS.running).toBe('bg-orion-gold')
  })

  it('has exactly 5 keys', () => {
    expect(Object.keys(HEALTH_BAR_COLORS)).toHaveLength(5)
  })
})

describe('formatCreatedBy', () => {
  it('returns "Orion Butler" for agent', () => {
    expect(formatCreatedBy('agent')).toBe('Orion Butler')
  })

  it('returns "You" for user', () => {
    expect(formatCreatedBy('user')).toBe('You')
  })
})
