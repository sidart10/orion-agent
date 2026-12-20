/**
 * Question Types
 * Extracted from streamingMachine.ts (TD-007)
 *
 * AskUserQuestion feature type definitions.
 */

/**
 * Active question awaiting user response
 * (AskUserQuestion Feature)
 */
export interface ActiveQuestion {
  /** Unique request ID for correlating response */
  requestId: string
  /** Conversation ID this question belongs to */
  conversationId: string
  /** The questions to ask (may be multiple) */
  questions: Array<{
    index: number
    question: string
    header: string
    options: Array<{ value: string; label: string; description?: string }>
    multiSelect: boolean
  }>
  /** Current question index for multi-question flow */
  currentIndex: number
  /** Accumulated answers */
  answers: Record<string, string>
  /** Question status - pending until answered */
  status: 'pending' | 'completed' | 'skipped'
}
