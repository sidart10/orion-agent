/**
 * Activity Stream V3 Types
 *
 * Extended types for Claude Code-style activity stream UI.
 * Builds on base ActivityStream types with V3-specific additions.
 *
 * Plan B Cleanup: Now imports from shared activity-types.ts
 */

import type { ActivityItem, PermissionResponse } from '../activity-types'

// =============================================================================
// External Tool Types
// =============================================================================

/**
 * External tool provider identification
 * Used for brand logo display via Iconify
 */
export type ExternalToolProvider =
  | 'slack'
  | 'gmail'
  | 'github'
  | 'calendar'
  | 'notion'
  | 'linear'
  | 'jira'
  | 'figma'
  | 'drive'
  | 'salesforce'
  | 'outlook'
  | 'teams'
  | 'asana'
  | 'gitlab'
  | 'bitbucket'
  | 'sheets'
  | 'docs'
  | 'hubspot'
  | 'unknown'

export interface ExternalToolInfo {
  provider: ExternalToolProvider
  action: string // e.g., "Searching #engineering", "Found 3 emails"
}

// =============================================================================
// TodoWrite Types
// =============================================================================

export interface TodoWriteInfo {
  itemCount: number
  linkAction?: () => void // "view in sidebar" callback
}

// =============================================================================
// Grouped Activity Types
// =============================================================================

/**
 * Grouped activity for summary display
 * When collapsed, multiple tools are shown as a single summary line
 */
export interface ActivityGroup {
  id: string
  items: ActivityItem[]
  summary: string // "Read 3 files, searched 12 matches"
  totalDurationMs?: number
  isComplete: boolean
  hasError: boolean
}

// =============================================================================
// V3 Component Props
// =============================================================================

export interface ActivityStreamV3Props {
  items: ActivityItem[]
  isStreaming: boolean
  defaultCollapsed?: boolean // Default: false (expanded)
  onCancel?: () => void
  onPermissionRespond?: (response: PermissionResponse) => Promise<void>
  /** Callback to send a message to the conversation (for OAuth auto-continue) */
  onSendMessage?: (message: string) => void
  completionStats?: {
    costUsd: number
    tokenCount: number
    durationMs: number
    stopReason: string
  }
  className?: string
}

export interface StatusDotProps {
  isActive: boolean
  hasError?: boolean
  className?: string
}

export interface SpinnerProps {
  /** Size in pixels (default: 12 = w-3 h-3) */
  size?: 'sm' | 'md'
  className?: string
}

export interface ToolItemV3Props {
  name: string
  args?: string // Request JSON
  result?: string // Response JSON
  status: 'pending' | 'running' | 'complete' | 'error' | 'cancelled'
  isError?: boolean
  durationMs?: number
  className?: string
}

export interface ToolDetailV3Props {
  request?: string // Request JSON string
  response?: string // Response JSON string
  className?: string
}

export interface TodoWriteItemProps {
  itemCount: number
  className?: string
}

export interface SubagentItemV3Props {
  agentType: string
  description: string
  status: 'running' | 'complete' | 'error' | 'cancelled'
  durationMs?: number
  tokensUsed?: number // Token count from agent result
  nestedTools?: Array<{ name: string; status: 'complete' | 'running' }>
  /** AI-generated progress summary (from SDK task_progress events) */
  progressSummary?: string
  /** Tool count from task_progress */
  toolUses?: number
  className?: string
}

export interface HookItemV3Props {
  /** Hook name (e.g., 'memory-awareness.mjs') */
  name: string
  /** Hook event type (e.g., 'UserPromptSubmit', 'PreToolUse') */
  hookEventType?: string
  /** Whether hook succeeded */
  success: boolean
  /** Duration in milliseconds */
  durationMs?: number
  /** Error message if failed */
  error?: string
  className?: string
}
