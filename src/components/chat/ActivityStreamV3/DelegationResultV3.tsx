'use client'

/**
 * DelegationResultV3 Component
 *
 * Renders CLI delegation results inline in the chat activity stream.
 * Shows model badge with brand-color dot, description, status, duration,
 * collapsible result body, and shimmer animation for running state.
 *
 * Phase 3: Unified Delegation Pipeline.
 */

import { memo, useState, useEffect } from 'react'
import { ChevronRight, Check, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Spinner } from './Spinner'

export interface DelegationResultV3Props {
  tool: string
  description: string
  status: 'running' | 'completed' | 'failed' | 'stopped'
  result?: string
  durationMs?: number
  totalTokens?: number
  executionId?: string
  model?: string
  className?: string
}

/** Model brand colors for the status dot — uses orion-* semantic tokens */
const MODEL_COLORS: Record<string, string> = {
  gemini: 'bg-orion-info',
  codex: 'bg-orion-success',
  claude: 'bg-orion-gold',
  qwen: 'bg-orion-fg-muted',
  opencode: 'bg-orion-fg-muted',
}

function getModelColor(tool: string): string {
  return MODEL_COLORS[tool.toLowerCase()] || 'bg-orion-fg-muted'
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`
  if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`
  return `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`
}

export const DelegationResultV3 = memo(function DelegationResultV3({
  tool,
  description,
  status,
  result,
  durationMs,
  totalTokens,
  executionId,
  model,
  className,
}: DelegationResultV3Props) {
  const isRunning = status === 'running'
  const isError = status === 'failed'
  const [isExpanded, setIsExpanded] = useState(isRunning)

  // Auto-collapse on success — keep expanded on failure so user can read error
  useEffect(() => {
    if (status === 'completed' || status === 'stopped') {
      setIsExpanded(false)
    }
  }, [status])

  return (
    <div
      className={cn(
        'border-l-2 pl-3 py-1 space-y-1',
        isError ? 'border-orion-error' : 'border-orion-gold',
        className,
      )}
      data-testid="delegation-result-v3"
    >
      {/* Header row */}
      <button
        type="button"
        className="flex items-center gap-2 py-0.5 w-full text-left"
        onClick={() => result && setIsExpanded(!isExpanded)}
      >
        {/* Collapse chevron */}
        {result ? (
          <ChevronRight
            className={cn(
              'w-3 h-3 text-orion-fg-subtle transition-transform duration-150',
              isExpanded && 'rotate-90',
            )}
          />
        ) : (
          <div className="w-3" />
        )}

        {/* Model dot + name badge */}
        <span className="flex items-center gap-1.5">
          <span className={cn('w-2 h-2', getModelColor(tool))} />
          <span className="text-orion-2xs font-semibold uppercase tracking-[0.06em] text-orion-fg-muted">
            {tool}
          </span>
        </span>

        {/* Description */}
        <span
          className={cn(
            'text-orion-xs truncate',
            isRunning ? 'text-shimmer' : isError ? 'text-orion-error' : 'text-orion-fg-muted',
          )}
        >
          {description}
        </span>

        {/* Status + metadata */}
        <span className="ml-auto flex items-center gap-2">
          {isRunning && (
            <>
              <Spinner size="sm" />
              <span className="text-orion-2xs text-orion-fg-muted">running</span>
            </>
          )}
          {status === 'completed' && (
            <>
              <Check className="w-3 h-3 text-orion-success" />
              <span className="text-orion-2xs text-orion-success">done</span>
            </>
          )}
          {isError && (
            <>
              <X className="w-3 h-3 text-orion-error" />
              <span className="text-orion-2xs text-orion-error">failed</span>
            </>
          )}
          {status === 'stopped' && (
            <span className="text-orion-2xs text-orion-warning">stopped</span>
          )}

          {durationMs !== undefined && (
            <span className="text-orion-2xs text-orion-fg-subtle">
              {formatDuration(durationMs)}
            </span>
          )}

          {totalTokens !== undefined && totalTokens > 0 && (
            <span className="text-orion-2xs text-orion-fg-subtle">
              ~{(totalTokens / 1000).toFixed(1)}k
            </span>
          )}
        </span>
      </button>

      {/* Collapsible result body */}
      {isExpanded && result && (
        <div className="ml-7 text-orion-xs text-orion-fg-muted whitespace-pre-wrap max-h-[300px] overflow-y-auto">
          {result}
        </div>
      )}

      {/* Footer: model version + execution ID */}
      {!isRunning && (model || executionId) && (
        <div className="ml-7 flex items-center gap-3 text-orion-2xs text-orion-fg-subtle">
          {model && <span>{model}</span>}
          {executionId && <span className="tabular-nums">{executionId}</span>}
        </div>
      )}
    </div>
  )
})
