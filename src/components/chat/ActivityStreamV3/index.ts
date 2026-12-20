/**
 * Activity Stream V3 - Barrel Export
 *
 * Claude Code-style inline activity stream with:
 * - Shimmer animations on text while working
 * - Gold dot pulse while active
 * - Two-level collapse (summary + tool detail)
 * - Dark themed code blocks
 * - External tool brand logos
 * - TodoWrite, Subagent token count, Hook display
 */

// Main component
export { ActivityStreamV3, default } from './ActivityStreamV3'
export type { ActivityStreamV3Props } from './types'

// Sub-components
export { StatusDot } from './StatusDot'
export type { StatusDotProps } from './StatusDot'

export { Spinner } from './Spinner'
export type { SpinnerProps } from './Spinner'

export { ToolItemV3 } from './ToolItemV3'
export type { ToolItemV3Props } from './ToolItemV3'

export { ToolDetailV3 } from './ToolDetailV3'
export type { ToolDetailV3Props } from './ToolDetailV3'

export { TodoWriteItem } from './TodoWriteItem'
export type { TodoWriteItemProps } from './TodoWriteItem'

export { SubagentItemV3 } from './SubagentItemV3'
export type { SubagentItemV3Props } from './SubagentItemV3'

export { DelegationResultV3 } from './DelegationResultV3'
export type { DelegationResultV3Props } from './DelegationResultV3'

export { HookItemV3 } from './HookItemV3'
export type { HookItemV3Props } from './HookItemV3'

export { ThinkingItemV3 } from './ThinkingItemV3'
export type { ThinkingItemV3Props } from './ThinkingItemV3'

export { CompletionStatsV3 } from './CompletionStatsV3'
export type { CompletionStatsV3Props } from './CompletionStatsV3'

// Types
export type {
  ExternalToolProvider,
  ExternalToolInfo,
  TodoWriteInfo,
  ActivityGroup,
} from './types'

// Utilities
export { getToolLogo, isExternalTool, getExternalLogos, TOOL_LOGO_MAP } from './utils/toolLogos'
export { generateSummary, formatDuration, formatTokens } from './utils/summaryText'
