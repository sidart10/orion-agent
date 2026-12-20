/**
 * Title Generator Service
 * Session Title Generation Feature
 *
 * Extracts meaningful titles from user's first message.
 * Pure extraction - no LLM call needed (TIGER-1 mitigation).
 */

/**
 * Extract a title from the user's first message
 *
 * Uses heuristics to create a concise title:
 * 1. If message has a sentence ending before 60 chars, use first sentence (without the punctuation)
 * 2. If message is short enough (<=40 chars), use it as-is
 * 3. Otherwise, truncate at word boundary around 40 chars
 *
 * @param message - The user's first message
 * @returns A title string (max ~60 chars)
 */
export function extractTitle(message: string): string {
  // Handle empty/whitespace messages
  if (!message || !message.trim()) {
    return 'New conversation'
  }

  // Remove newlines and collapse multiple spaces
  const cleaned = message.replace(/\s+/g, ' ').trim()

  // Try to find first sentence (ends with . ! or ?)
  // Do this BEFORE checking length - we always want to extract first sentence if possible
  const sentenceEnd = cleaned.search(/[.!?]/)
  if (sentenceEnd > 0 && sentenceEnd < 60) {
    return cleaned.slice(0, sentenceEnd)
  }

  // If already short enough (and no sentence ending found), use as-is
  if (cleaned.length <= 40) {
    return cleaned
  }

  // Truncate at word boundary around 40 chars
  const truncated = cleaned.slice(0, 40)
  const lastSpace = truncated.lastIndexOf(' ')

  // If we found a reasonable word boundary (not too close to start)
  if (lastSpace > 20) {
    return truncated.slice(0, lastSpace) + '...'
  }

  // Otherwise just truncate and add ellipsis
  return truncated + '...'
}
