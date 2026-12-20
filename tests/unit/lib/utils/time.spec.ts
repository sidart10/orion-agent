/**
 * Time Utilities Unit Tests
 *
 * Story 3.15: Session Metadata Display
 *
 * Test ID Convention: 3.15-TIME-{SEQ}
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { formatRelativeTime, formatSessionDate } from '@/lib/utils/time'

// Use fake timers for consistent testing
beforeEach(() => {
  vi.useFakeTimers()
  // Set "now" to January 27, 2026 at 12:00:00 UTC
  vi.setSystemTime(new Date('2026-01-27T12:00:00Z'))
})

afterEach(() => {
  vi.useRealTimers()
})

// =============================================================================
// formatRelativeTime Tests
// =============================================================================

describe('formatRelativeTime', () => {
  // 3.15-TIME-001: Returns "Just now" for timestamps < 60 seconds ago
  it('3.15-TIME-001: returns "Just now" for recent timestamps', () => {
    const now = new Date().toISOString()
    expect(formatRelativeTime(now)).toBe('Just now')

    const thirtySecondsAgo = new Date(Date.now() - 30 * 1000).toISOString()
    expect(formatRelativeTime(thirtySecondsAgo)).toBe('Just now')
  })

  // 3.15-TIME-002: Returns minutes format for < 60 minutes
  it('3.15-TIME-002: returns minutes format for recent past', () => {
    const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString()
    expect(formatRelativeTime(fiveMinAgo)).toBe('5m ago')

    const thirtyMinAgo = new Date(Date.now() - 30 * 60 * 1000).toISOString()
    expect(formatRelativeTime(thirtyMinAgo)).toBe('30m ago')
  })

  // 3.15-TIME-003: Returns hours format for < 24 hours
  it('3.15-TIME-003: returns hours format for same day', () => {
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()
    expect(formatRelativeTime(twoHoursAgo)).toBe('2h ago')

    const tenHoursAgo = new Date(Date.now() - 10 * 60 * 60 * 1000).toISOString()
    expect(formatRelativeTime(tenHoursAgo)).toBe('10h ago')
  })

  // 3.15-TIME-004: Returns "Yesterday" for exactly 24 hours ago
  it('3.15-TIME-004: returns "Yesterday" for yesterday', () => {
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
    expect(formatRelativeTime(yesterday)).toBe('Yesterday')
  })

  // 3.15-TIME-005: Returns days format for < 7 days
  it('3.15-TIME-005: returns days format for this week', () => {
    const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString()
    expect(formatRelativeTime(threeDaysAgo)).toBe('3d ago')

    const sixDaysAgo = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000).toISOString()
    expect(formatRelativeTime(sixDaysAgo)).toBe('6d ago')
  })

  // 3.15-TIME-006: Returns weeks format for < 30 days
  it('3.15-TIME-006: returns weeks format for this month', () => {
    const twoWeeksAgo = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000).toISOString()
    expect(formatRelativeTime(twoWeeksAgo)).toBe('2w ago')

    const threeWeeksAgo = new Date(Date.now() - 21 * 24 * 60 * 60 * 1000).toISOString()
    expect(formatRelativeTime(threeWeeksAgo)).toBe('3w ago')
  })

  // 3.15-TIME-007: Returns formatted date for > 30 days
  it('3.15-TIME-007: returns formatted date for old timestamps', () => {
    const twoMonthsAgo = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000).toISOString()
    // Nov 28 (60 days before Jan 27)
    expect(formatRelativeTime(twoMonthsAgo)).toBe('Nov 28')
  })
})

// =============================================================================
// formatSessionDate Tests
// =============================================================================

describe('formatSessionDate', () => {
  // 3.15-TIME-008: Formats date as "Month Day, Year"
  it('3.15-TIME-008: formats date as full date string', () => {
    const timestamp = '2026-01-27T10:00:00Z'
    expect(formatSessionDate(timestamp)).toBe('January 27, 2026')
  })

  // 3.15-TIME-009: Handles different months
  it('3.15-TIME-009: handles different months correctly', () => {
    expect(formatSessionDate('2026-03-15T10:00:00Z')).toBe('March 15, 2026')
    expect(formatSessionDate('2026-12-01T10:00:00Z')).toBe('December 1, 2026')
  })
})
