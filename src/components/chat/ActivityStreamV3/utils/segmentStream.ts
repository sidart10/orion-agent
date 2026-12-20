/**
 * Activity Stream Segmentation Utility
 *
 * Transforms a flat activity stream into segments for Claude Code-style rendering:
 * - Text items become standalone markdown bubbles
 * - Non-text items (tools, thinking, questions, etc.) group into collapsible chains
 * - Segments preserve order for proper interleaving
 */

import type { ActivityItem, TextItem } from '../../activity-types'

/**
 * A segment is either:
 * - A chain of non-text activity items (collapsible)
 * - A single text item (standalone markdown bubble)
 */
export type StreamSegment =
  | { type: 'chain'; items: Exclude<ActivityItem, TextItem>[] }
  | { type: 'text'; item: TextItem }

/**
 * Segments an activity stream into alternating text and chain segments.
 * Text items become standalone segments; all other items group into chains.
 *
 * @param items - Raw activity stream from streaming machine
 * @returns Array of segments for rendering
 *
 * @example
 * // Input: [thinking, text, tool, tool, text, tool]
 * // Output: [
 * //   { type: 'chain', items: [thinking] },
 * //   { type: 'text', item: text1 },
 * //   { type: 'chain', items: [tool1, tool2] },
 * //   { type: 'text', item: text2 },
 * //   { type: 'chain', items: [tool3] }
 * // ]
 */
export function segmentActivityStream(items: ActivityItem[]): StreamSegment[] {
  const segments: StreamSegment[] = []
  let currentChain: Exclude<ActivityItem, TextItem>[] = []

  for (const item of items) {
    if (item.type === 'text') {
      // Flush current chain before text
      if (currentChain.length > 0) {
        segments.push({ type: 'chain', items: currentChain })
        currentChain = []
      }
      // Add text as standalone segment (skip empty). Partial (still-streaming)
      // text renders progressively — AgentMessage shows it as plain text with
      // the gold beam, then swaps to markdown once finalized (see
      // docs/architecture/frontend-streaming-pipeline.md).
      const textItem = item as TextItem
      if (textItem.content && textItem.content.trim().length > 0) {
        segments.push({ type: 'text', item: textItem })
      }
    } else {
      // Accumulate non-text items into chain
      currentChain.push(item as Exclude<ActivityItem, TextItem>)
    }
  }

  // Flush remaining chain
  if (currentChain.length > 0) {
    segments.push({ type: 'chain', items: currentChain })
  }

  return segments
}
