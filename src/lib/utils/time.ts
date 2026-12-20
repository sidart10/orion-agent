/**
 * Time Utilities
 * Story 3.15: Session Metadata Display
 *
 * Relative time formatting for session timestamps.
 * Uses lightweight implementation (no date-fns dependency for MVP).
 */

/**
 * Formats a timestamp as relative time ("2 hours ago", "Yesterday", etc.)
 * @param isoTimestamp - ISO 8601 timestamp string
 * @returns Human-readable relative time string
 */
export function formatRelativeTime(isoTimestamp: string): string {
  const date = new Date(isoTimestamp)
  const now = new Date()
  const diffMs = now.getTime() - date.getTime()
  const diffSeconds = Math.floor(diffMs / 1000)
  const diffMinutes = Math.floor(diffSeconds / 60)
  const diffHours = Math.floor(diffMinutes / 60)
  const diffDays = Math.floor(diffHours / 24)

  // Less than a minute
  if (diffSeconds < 60) {
    return 'Just now'
  }

  // Less than an hour
  if (diffMinutes < 60) {
    return `${diffMinutes}m ago`
  }

  // Less than a day
  if (diffHours < 24) {
    return `${diffHours}h ago`
  }

  // Yesterday
  if (diffDays === 1) {
    return 'Yesterday'
  }

  // Less than a week
  if (diffDays < 7) {
    return `${diffDays}d ago`
  }

  // Less than a month
  if (diffDays < 30) {
    const weeks = Math.floor(diffDays / 7)
    return `${weeks}w ago`
  }

  // Fallback to date
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  })
}

/**
 * Formats a timestamp for display in session title
 * @param isoTimestamp - ISO 8601 timestamp string
 * @returns Formatted date string ("January 27, 2026")
 */
export function formatSessionDate(isoTimestamp: string): string {
  const date = new Date(isoTimestamp)
  return date.toLocaleDateString('en-US', {
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  })
}
