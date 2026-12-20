'use client'

/**
 * SubagentItemV3 — inline `.agent-thread` card (S1, chat-v3-subagent-streaming).
 *
 * A dispatched subagent renders as an inline card in the message flow:
 *   identity-colored dot (DF4) + resolved real name (DF2) + live summary +
 *   status states + collapsible nested TOOLS.
 *
 * Single-level only: nested SUBAGENT delegation chains (subagent-calls-subagent)
 * are the DF5 follow-on (the streaming-machine data model is one-level today).
 *
 * Constraints: NO_LINES (no divider/strip; containment = shadow + inset ring),
 * NO_SHIMMER (running = dot pulse, not a text shimmer), Inter throughout,
 * orion-* tokens + the orion-agent-* identity palette, radius via the v4
 * carve-out attrs (`rounded-10`/`rounded-dot`). Every data-testid preserved.
 */

import { memo, useState, useEffect } from 'react'
import { Check, X, RotateCcw, Square } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Spinner } from './Spinner'
import { useAgents } from '@/hooks/useAgents'
import { resolveDisplayName, resolveAgentColor } from './utils/agent-display'
import { formatToolNameForDisplay } from '@/lib/tool-naming'
import type { NestedToolInfo } from '../activity-types'

export interface SubagentItemV3Props {
  agentType: string
  description: string
  status: 'running' | 'complete' | 'error' | 'cancelled' | 'interrupted'
  durationMs?: number
  tokensUsed?: number
  nestedTools?: NestedToolInfo[]
  /** AI-generated progress summary (from SDK task_progress events) */
  progressSummary?: string
  /** Tool count from task_progress */
  toolUses?: number
  /** Whether this agent was spawned with run_in_background: true */
  isBackground?: boolean
  /** Callback to stop a running background agent (Phase 6) */
  onStop?: () => void
  className?: string
}

/**
 * Format token count for display
 * e.g., 4231 -> "~4.2k"
 */
function formatTokens(tokens: number): string {
  if (tokens >= 1000) {
    return `~${(tokens / 1000).toFixed(1)}k`
  }
  return `~${tokens}`
}

/**
 * SubagentItemV3 — inline `.agent-thread` card with collapsible nested tools.
 *
 * Resolves the real display name + identity color from the slug, renders the
 * live state (running pulse / done-drained / error / interrupted), and lists
 * nested tool calls. Auto-collapses on completion.
 */
export const SubagentItemV3 = memo(function SubagentItemV3({
  agentType,
  description,
  status,
  durationMs,
  tokensUsed,
  nestedTools,
  progressSummary,
  toolUses,
  isBackground,
  onStop,
  className,
}: SubagentItemV3Props) {
  // DF2 + DF4: resolve real name + identity color from the slug. useAgents is
  // fetched ONCE here (5s-cached) so vault + user-edited names resolve too.
  const { agents: runtimeAgents } = useAgents()
  const displayName = resolveDisplayName(agentType, runtimeAgents)
  const identityColor = resolveAgentColor(agentType)

  const isRunning = status === 'running'
  const isComplete = status === 'complete'
  const isError = status === 'error'
  const isCancelled = status === 'cancelled'
  const isInterrupted = status === 'interrupted'
  const [isExpanded, setIsExpanded] = useState(true)
  const hasTools = nestedTools && nestedTools.length > 0

  // Auto-collapse when agent completes, errors, was cancelled, or was interrupted
  useEffect(() => {
    if (
      status === 'complete' ||
      status === 'error' ||
      status === 'cancelled' ||
      status === 'interrupted'
    ) {
      setIsExpanded(false)
    }
  }, [status])

  // Identity dot treatment by state:
  //   running     → identity color + pulse (reduced-motion auto-gated by the
  //                 global prefers-reduced-motion CSS reset for animations)
  //   complete /
  //   cancelled   → drained grey (orion-fg-faint)
  //   error       → orion-error
  //   interrupted → hollow 1.5px identity ring (paused/awaiting treatment)
  let dotStyle: React.CSSProperties | undefined
  let dotClass = 'w-1.5 h-1.5 rounded-dot shrink-0'
  if (isRunning) {
    dotStyle = { backgroundColor: identityColor }
    dotClass += ' animate-pulse'
  } else if (isError) {
    dotClass += ' bg-orion-error'
  } else if (isInterrupted) {
    dotStyle = { borderColor: identityColor }
    dotClass += ' bg-transparent border-[1.5px]'
  } else {
    // complete / cancelled — drained
    dotClass += ' bg-orion-fg-faint'
  }

  // Name color tracks the same drained/error semantics (identity lives on the
  // dot, not the name — replaces the old gold/warning/success name scheme).
  const nameColor = isError
    ? 'text-orion-error'
    : isRunning
      ? 'text-orion-fg-muted'
      : 'text-orion-fg-faint'

  return (
    <div
      className={cn('w-full rounded-10 bg-orion-surface overflow-hidden', className)}
      // Containment = soft drop shadow + 1px inset ring (NO flat border, per the
      // mockup). Inline because the multi-layer rgba shadow does not survive a
      // Tailwind arbitrary `shadow-[...]` value (the commas break the JIT parse).
      style={{ boxShadow: '0 1px 4px rgba(0,0,0,0.25), inset 0 0 0 1px rgba(255,255,255,0.04)' }}
      data-testid="subagent-item-v3"
    >
      {/* Head row — clickable to toggle the nested-tools body */}
      <button
        type="button"
        className="flex items-center gap-[7px] px-3 py-[9px] w-full text-left"
        onClick={() => hasTools && setIsExpanded(!isExpanded)}
      >
        {/* Identity dot (DF4) */}
        <span
          aria-hidden="true"
          data-testid="agent-identity-dot"
          className={dotClass}
          style={dotStyle}
        />

        {/* Resolved real name (DF2) */}
        <span
          className={cn('text-[11.5px] font-medium shrink-0', nameColor)}
          data-testid="agent-type"
        >
          {displayName}
        </span>

        {/* Background badge — thin outlined pill (NOT filled) */}
        {isBackground && (
          <span
            className="text-[8.5px] uppercase tracking-wide px-1 py-px border border-orion-fg-faint/50 text-orion-fg-faint shrink-0"
            data-testid="background-badge"
          >
            BG
          </span>
        )}

        {/* Live summary (NO shimmer) */}
        <span className="text-[10px] text-orion-fg-subtle truncate max-w-[220px]">
          {description}
        </span>

        {/* Progress summary (from SDK task_progress) */}
        {progressSummary && isRunning && (
          <span
            className="text-[10px] text-orion-fg-subtle truncate max-w-[180px]"
            data-testid="progress-summary"
          >
            {progressSummary}
          </span>
        )}

        {/* Collapsed tool count (from nested tools or task_progress) */}
        {!isExpanded && hasTools && (
          <span className="text-[9px] text-orion-fg-faint" data-testid="collapsed-tool-count">
            ({nestedTools.length} tool{nestedTools.length !== 1 ? 's' : ''})
          </span>
        )}
        {isRunning && !hasTools && toolUses !== undefined && toolUses > 0 && (
          <span className="text-[9px] text-orion-fg-faint" data-testid="task-tool-count">
            ({toolUses} tool{toolUses !== 1 ? 's' : ''})
          </span>
        )}

        {/* Status + metadata */}
        <span className="ml-auto flex items-center gap-2">
          {isComplete && (
            <span className="text-[9px] text-orion-success" data-testid="done-label">done</span>
          )}
          {isError && (
            <span className="text-[9px] text-orion-error" data-testid="error-label">error</span>
          )}
          {isCancelled && (
            <span className="text-[9px] text-orion-fg-faint" data-testid="cancelled-label">cancelled</span>
          )}
          {isInterrupted && (
            <span className="text-[9px] text-orion-fg-faint" data-testid="interrupted-label">interrupted</span>
          )}
          {isRunning && (
            <>
              <span className="text-[9px] text-orion-fg-muted" data-testid="running-label">running</span>
              {isBackground && onStop && (
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); onStop(); }}
                  className="text-orion-fg-muted hover:text-orion-error transition-colors p-0.5"
                  data-testid="stop-button"
                  title="Stop background agent"
                >
                  <Square className="w-2.5 h-2.5 fill-current" />
                </button>
              )}
            </>
          )}

          {durationMs !== undefined && (
            <span className="text-[9px] tabular-nums text-orion-fg-faint" data-testid="duration">
              {durationMs < 1000 ? `${durationMs}ms` : `${(durationMs / 1000).toFixed(1)}s`}
            </span>
          )}

          {tokensUsed !== undefined && (
            <span className="text-[9px] tabular-nums text-orion-fg-faint" data-testid="token-count">
              {formatTokens(tokensUsed)}
            </span>
          )}

          {/* Chevron — 7px ▶, rotates open (no decorative line) */}
          {hasTools && (
            <span
              aria-hidden="true"
              className={cn(
                'text-[7px] text-orion-fg-faint transition-transform duration-150',
                isExpanded && 'rotate-90',
              )}
            >
              ▶
            </span>
          )}
        </span>
      </button>

      {/* Nested tools body — indent only, NO border-l line (NO_LINES) */}
      {isExpanded && hasTools && (
        <div className="px-3 pb-2.5 pl-[27px] space-y-0.5" data-testid="nested-tools-container">
          {nestedTools.map((tool) => (
            <div
              key={tool.id}
              className="flex items-center gap-2 py-0.5 text-[10px] text-orion-fg-subtle"
              data-testid="nested-tool"
            >
              {/* Status indicator */}
              {tool.status === 'running' || tool.status === 'pending' ? (
                <Spinner size="sm" />
              ) : tool.status === 'error' || tool.isError ? (
                <X className="w-2.5 h-2.5 text-orion-error" />
              ) : tool.status === 'interrupted' ? (
                <RotateCcw className="w-2.5 h-2.5 text-orion-warning" />
              ) : (
                <Check className="w-2.5 h-2.5 text-orion-success" />
              )}
              {/* Tool name (shared lib formatter — humanizes mcp__ names) */}
              <span className="text-[10px]">
                {formatToolNameForDisplay(tool.name)}
              </span>
              {/* Brief args */}
              {tool.args && (
                <span className="truncate max-w-[150px] text-orion-fg-faint text-[10px]">
                  {tool.args.length > 30 ? tool.args.slice(0, 30) + '...' : tool.args}
                </span>
              )}
              {/* Duration */}
              {tool.completedAt && tool.startedAt && (
                <span className="ml-auto text-[10px] tabular-nums text-orion-fg-faint">
                  {(tool.completedAt - tool.startedAt) < 1000
                    ? `${tool.completedAt - tool.startedAt}ms`
                    : `${((tool.completedAt - tool.startedAt) / 1000).toFixed(1)}s`}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
})
