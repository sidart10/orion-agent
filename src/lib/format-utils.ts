/**
 * Shared formatting utilities for human-readable file sizes and relative dates.
 *
 * Extracted from duplicate implementations across resources components:
 * - ResourceFileList.tsx
 * - SessionLogsList.tsx
 * - FileRow.tsx
 * - MediaLightbox.tsx
 */

/** Format byte count as human-readable size (B / KB / MB). */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/** Format a Date as a relative label (Today, Yesterday, Xd ago, Xw ago, or "Mon DD"). */
export function formatRelativeDate(date: Date): string {
  const diffDays = Math.floor((Date.now() - date.getTime()) / (1000 * 60 * 60 * 24))
  if (diffDays === 0) return 'Today'
  if (diffDays === 1) return 'Yesterday'
  if (diffDays < 7) return `${diffDays}d ago`
  if (diffDays < 30) return `${Math.floor(diffDays / 7)}w ago`
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}
