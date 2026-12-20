/**
 * Activity Stream Size Guard
 *
 * Pure function that truncates activity stream items to fit within
 * a size limit. Replaces large tool results with placeholders while
 * preserving metadata.
 *
 * Extracted from streaming-session.ts (Phase 3.5)
 */

import { logger } from '@/lib/logger'

export const MAX_ACTIVITY_STREAM_SIZE = 50 * 1024 // 50KB

/**
 * Truncate activity stream to fit within size limit
 * Replaces large tool results with placeholder while preserving metadata
 */
export function truncateActivityStream(items: unknown[]): unknown[] {
  // First check if we're under the limit
  const serialized = JSON.stringify(items)
  const sizeInBytes = new TextEncoder().encode(serialized).length

  if (sizeInBytes <= MAX_ACTIVITY_STREAM_SIZE) {
    return items
  }

  // Log warning about truncation
  logger.warn(
    `[StreamingSession] Activity stream size (${sizeInBytes} bytes) exceeds ${MAX_ACTIVITY_STREAM_SIZE} bytes, truncating tool results`
  )

  // Truncate large tool results
  const truncated = items.map((item) => {
    const typedItem = item as { type?: string; result?: unknown; content?: string }
    if (typedItem.type === 'tool' && typedItem.result !== undefined) {
      const resultStr = typeof typedItem.result === 'string'
        ? typedItem.result
        : JSON.stringify(typedItem.result)

      // If result is large, replace with placeholder
      if (resultStr.length > 1000) {
        return {
          ...typedItem,
          result: `[truncated: ${resultStr.length} chars]`,
        }
      }
    }
    // Also truncate large thinking content if needed
    if (typedItem.type === 'thinking' && typedItem.content && typedItem.content.length > 5000) {
      return {
        ...typedItem,
        content: typedItem.content.slice(0, 5000) + '... [truncated]',
      }
    }
    return item
  })

  // Re-check size after truncation
  const truncatedSerialized = JSON.stringify(truncated)
  const truncatedSize = new TextEncoder().encode(truncatedSerialized).length

  // If still over limit, do another pass with more aggressive truncation
  if (truncatedSize > MAX_ACTIVITY_STREAM_SIZE) {
    return truncated.map((item) => {
      const typedItem = item as { type?: string; result?: unknown }
      if (typedItem.type === 'tool' && typedItem.result !== undefined) {
        return {
          ...typedItem,
          result: '[truncated]',
        }
      }
      return item
    })
  }

  return truncated
}
