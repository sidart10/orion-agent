/**
 * Activity Stream Compatibility Layer
 * Phase 0: Serialization & Backward Compatibility
 *
 * Provides helpers for:
 * 1. Deriving activityStream from legacy toolCalls/toolResults
 * 2. Converting existing conversations to the new format
 *
 * TIGER-2 Mitigation: Lazy derivation approach - no database migration needed.
 * Existing conversations render using derived activityStream.
 */

import type {
  ActivityItem,
  ThinkingItem,
  ToolItem,
  ToolStatus,
  TextItem,
} from '@/components/chat/activity-types'

// =============================================================================
// Types from DB schema (avoid circular import)
// =============================================================================

interface LegacyToolCall {
  id: string
  name: string
  input?: unknown
  startedAt?: number
}

interface LegacyToolResult {
  toolId: string
  result?: unknown
  isError?: boolean
  completedAt?: number
}

// =============================================================================
// Derivation Helper
// =============================================================================

/**
 * Derive activityStream from legacy toolCalls/toolResults.
 * Used for conversations created before activityStream existed.
 *
 * @param toolCalls - Legacy tool calls array (from messages.toolCalls JSON)
 * @param toolResults - Legacy tool results array (from messages.toolResults JSON)
 * @param thinkingContent - Optional thinking content from message
 * @param textContent - Optional message content (for deriving text item)
 * @returns ActivityItem[] for timeline rendering
 *
 * @example
 * ```typescript
 * // In AgentMessage.tsx for old conversations:
 * const derivedStream = deriveActivityStream(
 *   message.toolCalls,
 *   message.toolResults,
 *   message.thinkingContent,
 *   message.content  // Include text for complete timeline
 * )
 * ```
 */
export function deriveActivityStream(
  toolCalls: LegacyToolCall[] | null | undefined,
  toolResults: LegacyToolResult[] | null | undefined,
  thinkingContent?: string,
  textContent?: string
): ActivityItem[] {
  const stream: ActivityItem[] = []

  // Use earliest tool startedAt as base timestamp, or current time
  const baseTimestamp =
    toolCalls?.[0]?.startedAt ?? Date.now()

  // Add text content as first item (for legacy messages that have content but no stream)
  // Text appears before thinking/tools in the timeline
  if (textContent && textContent.trim().length > 0) {
    stream.push({
      type: 'text',
      id: `text_derived_${baseTimestamp}`,
      content: textContent,
      timestamp: baseTimestamp - 2,  // Before thinking (-1) and tools
      isPartial: false,
    } as TextItem)
  }

  // Add thinking if present (appears before tools in timeline)
  if (thinkingContent && thinkingContent.trim().length > 0) {
    stream.push({
      type: 'thinking',
      id: `think_derived_${baseTimestamp}`,
      content: thinkingContent,
      // Thinking appears before tools, so use earliest tool time minus 1ms
      timestamp: baseTimestamp - 1,
      isStreaming: false,
    } as ThinkingItem)
  }

  // Convert toolCalls to ToolItems
  if (toolCalls && toolCalls.length > 0) {
    for (const call of toolCalls) {
      // Find matching result by toolId
      const result = toolResults?.find((r) => r.toolId === call.id)

      // Determine status based on result presence
      let status: ToolStatus = 'complete'
      if (result?.isError) {
        status = 'error'
      }

      // Format args as truncated JSON string
      const args = call.input
        ? JSON.stringify(call.input).slice(0, 100)
        : undefined

      stream.push({
        type: 'tool',
        id: call.id,
        name: call.name,
        args,
        status,
        result: result?.result,
        isError: result?.isError,
        // Use actual timestamps if available, fallback to base
        timestamp: call.startedAt ?? baseTimestamp,
        startedAt: call.startedAt,
        completedAt: result?.completedAt,
      } as ToolItem)
    }
  }

  return stream
}

/**
 * Check if an activityStream needs derivation.
 * Returns true if stream is empty/undefined but toolCalls exist.
 *
 * @param activityStream - Current activity stream (may be undefined for old sessions)
 * @param toolCalls - Legacy tool calls from message
 */
export function needsDerivation(
  activityStream: ActivityItem[] | undefined | null,
  toolCalls: LegacyToolCall[] | null | undefined
): boolean {
  // Has modern activityStream - no derivation needed
  if (activityStream && activityStream.length > 0) {
    return false
  }

  // Has legacy toolCalls - derivation needed
  if (toolCalls && toolCalls.length > 0) {
    return true
  }

  // Neither - nothing to derive
  return false
}

/**
 * Format tool arguments for display.
 * Truncates long arguments and formats common patterns.
 *
 * @param input - Tool input object
 * @param maxLength - Maximum string length (default: 100)
 */
export function formatToolArgs(input: unknown, maxLength = 100): string {
  if (input === undefined || input === null) {
    return ''
  }

  // Handle string input directly
  if (typeof input === 'string') {
    if (input.length <= maxLength) {
      return input
    }
    return input.slice(0, maxLength - 3) + '...'
  }

  // Stringify objects
  try {
    const json = JSON.stringify(input)
    if (json.length <= maxLength) {
      return json
    }
    return json.slice(0, maxLength - 3) + '...'
  } catch {
    return '[complex object]'
  }
}
