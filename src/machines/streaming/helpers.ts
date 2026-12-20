/**
 * Streaming Machine Helpers
 * Extracted from streamingMachine.ts (TD-007)
 *
 * Pure utility functions used by the streaming state machine actions.
 */

/**
 * Append text chunk with spacing normalization.
 * SDK streams text in token-aligned chunks which may drop spaces between sentences.
 * This ensures proper spacing when prev ends with sentence-ending punctuation
 * and next starts with a capital letter.
 */
export function appendWithSpacing(prev: string, next: string): string {
  if (!prev || !next) return prev + next

  const lastChar = prev[prev.length - 1]
  const firstChar = next[0]

  // If previous ends with sentence-ending punctuation and next starts with
  // a capital letter (new sentence), ensure there's a space between them
  const sentenceEnders = '.!?'
  const isUpperCase = firstChar >= 'A' && firstChar <= 'Z'

  if (sentenceEnders.includes(lastChar) && isUpperCase) {
    return prev + ' ' + next
  }

  return prev + next
}
