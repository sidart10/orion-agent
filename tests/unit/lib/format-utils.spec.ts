/**
 * Tests for src/lib/format-utils.ts — shared formatSize and formatRelativeDate utilities.
 */

import { describe, it, expect, vi, afterEach } from 'vitest'
import { formatSize, formatRelativeDate } from '@/lib/format-utils'

describe('formatSize', () => {
  it('returns bytes for values under 1 KB', () => {
    expect(formatSize(0)).toBe('0 B')
    expect(formatSize(512)).toBe('512 B')
    expect(formatSize(1023)).toBe('1023 B')
  })

  it('returns KB for values between 1 KB and 1 MB', () => {
    expect(formatSize(1024)).toBe('1 KB')
    expect(formatSize(2048)).toBe('2 KB')
    expect(formatSize(1024 * 500)).toBe('500 KB')
  })

  it('rounds KB values to nearest integer', () => {
    expect(formatSize(1536)).toBe('2 KB') // 1.5 KB rounds to 2
    expect(formatSize(1280)).toBe('1 KB') // 1.25 KB rounds to 1
  })

  it('returns MB with one decimal for values >= 1 MB', () => {
    expect(formatSize(1024 * 1024)).toBe('1.0 MB')
    expect(formatSize(1024 * 1024 * 2.5)).toBe('2.5 MB')
    expect(formatSize(1024 * 1024 * 10)).toBe('10.0 MB')
  })

  it('handles exact boundary at 1024', () => {
    expect(formatSize(1024)).toBe('1 KB')
    expect(formatSize(1023)).toBe('1023 B')
  })

  it('handles exact boundary at 1 MB', () => {
    expect(formatSize(1024 * 1024)).toBe('1.0 MB')
    expect(formatSize(1024 * 1024 - 1)).toBe('1024 KB')
  })
})

describe('formatRelativeDate', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('returns "Today" for dates within the same day', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-03-14T15:00:00Z'))
    const today = new Date('2026-03-14T08:00:00Z')
    expect(formatRelativeDate(today)).toBe('Today')
  })

  it('returns "Yesterday" for dates 1 day ago', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-03-14T15:00:00Z'))
    const yesterday = new Date('2026-03-13T15:00:00Z')
    expect(formatRelativeDate(yesterday)).toBe('Yesterday')
  })

  it('returns "Xd ago" for dates 2-6 days ago', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-03-14T15:00:00Z'))
    const threeDaysAgo = new Date('2026-03-11T15:00:00Z')
    expect(formatRelativeDate(threeDaysAgo)).toBe('3d ago')

    const sixDaysAgo = new Date('2026-03-08T15:00:00Z')
    expect(formatRelativeDate(sixDaysAgo)).toBe('6d ago')
  })

  it('returns "Xw ago" for dates 7-29 days ago', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-03-14T15:00:00Z'))
    const sevenDaysAgo = new Date('2026-03-07T15:00:00Z')
    expect(formatRelativeDate(sevenDaysAgo)).toBe('1w ago')

    const twentyOneDaysAgo = new Date('2026-02-21T15:00:00Z')
    expect(formatRelativeDate(twentyOneDaysAgo)).toBe('3w ago')
  })

  it('returns formatted date for dates >= 30 days ago', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-03-14T15:00:00Z'))
    const oldDate = new Date('2026-01-15T15:00:00Z')
    const result = formatRelativeDate(oldDate)
    // Should be locale-formatted like "Jan 15"
    expect(result).toMatch(/Jan\s+15/)
  })
})
