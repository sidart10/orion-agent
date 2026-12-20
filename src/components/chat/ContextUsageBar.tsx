/**
 * ContextUsageBar Component
 * Phase 2.5D: Context window usage indicator with rich tooltip
 *
 * Shows a thin progress bar indicating how full the Claude context window is,
 * based on inputTokens from the COMPLETE event.
 *
 * Tooltip shows breakdown: cached/uncached input, output tokens, cost, free space.
 *
 * Thresholds:
 * - Green (emerald): < 75%
 * - Amber: 75-90%
 * - Red: > 90%
 */

import { useMemo } from 'react'
import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
  TooltipProvider,
} from '@/components/ui/tooltip'
import { getContextLimit, getModelLabel } from '@/lib/models'
import { cn } from '@/lib/utils'

export interface ContextTokenBreakdown {
  cacheReadTokens: number
  cacheCreationTokens: number
  uncachedInputTokens: number
  outputTokens: number
  costUsd: number
  model: string | null
  systemPromptTokensEstimate: number
  /** Real context window the engine ran with (TASK-004). When present the gauge
   *  prefers it over getContextLimit(model) so it matches the engine exactly even
   *  on a Pi turn (whose `model` is provider-stripped). Optional/null otherwise. */
  contextWindow?: number | null
}

interface ContextUsageBarProps {
  inputTokens: number
  breakdown?: ContextTokenBreakdown | null
}

function formatTokenCount(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return n.toLocaleString()
}

function formatPercent(n: number, total: number): string {
  if (total === 0) return '0%'
  return `${((n / total) * 100).toFixed(1)}%`
}

function formatCost(usd: number): string {
  if (usd < 0.01) return '<$0.01'
  return `$${usd.toFixed(2)}`
}

function formatModelName(model: string): string {
  // Use centralized model registry for friendly labels
  // Falls back to cleaned-up ID if not found
  const label = getModelLabel(model)
  if (label !== model) return label
  return model.replace(/-\d{8}$/, '')
}

function BreakdownRow({ label, tokens, total }: { label: string; tokens: number; total: number }) {
  return (
    <div className="flex justify-between gap-4">
      <span>{label}</span>
      <span className="tabular-nums">{formatTokenCount(tokens)} ({formatPercent(tokens, total)})</span>
    </div>
  )
}

/** Exported for direct unit testing (Radix Portal not needed) */
export function TooltipBody({
  inputTokens,
  breakdown,
  model,
}: {
  inputTokens: number
  breakdown: ContextTokenBreakdown | null | undefined
  /** Resolved model override — wins over breakdown.model (which is null on Pi turns). */
  model?: string | null
}) {
  const resolvedModel = model || breakdown?.model || ''
  // TASK-004: prefer the engine-supplied window; fall back to the selected/last
  // model's catalog window when the event didn't carry one.
  const contextLimit = breakdown?.contextWindow ?? getContextLimit(resolvedModel)
  const freeTokens = Math.max(0, contextLimit - inputTokens)
  const percentage = Math.min(100, (inputTokens / contextLimit) * 100)
  const pct = Math.round(percentage)
  const fillColor = percentage > 90 ? 'bg-orion-error' : percentage > 75 ? 'bg-orion-warning' : 'bg-orion-success'

  // Real per-category figures. Pi turns report no breakdown → only total + free.
  const systemEstimate = breakdown?.systemPromptTokensEstimate ?? 0
  const outputTokens = breakdown?.outputTokens ?? 0
  const messagesEstimate = breakdown
    ? Math.max(0, inputTokens - systemEstimate - outputTokens)
    : inputTokens
  const rows = [
    { name: 'Messages', tokens: messagesEstimate, dot: 'bg-orion-info', muted: false },
    breakdown && systemEstimate > 0 ? { name: 'System prompt', tokens: systemEstimate, dot: 'bg-orion-warning', muted: false } : null,
    breakdown && outputTokens > 0 ? { name: 'Output', tokens: outputTokens, dot: 'bg-orion-success', muted: false } : null,
    { name: 'Free space', tokens: freeTokens, dot: 'bg-orion-fg-faint', muted: true },
  ].filter((r): r is { name: string; tokens: number; dot: string; muted: boolean } => r !== null)

  return (
    <div className="w-full text-[11px]">
      {resolvedModel && (
        <div className="text-orion-fg-muted text-[10px] uppercase tracking-wider mb-1.5">
          {formatModelName(resolvedModel)}
        </div>
      )}

      {/* Header — context window total */}
      <div className="flex items-center justify-between">
        <span className="text-orion-fg-subtle">Context window</span>
        <span className="tabular-nums text-orion-fg-muted">
          {formatTokenCount(inputTokens)} / {formatTokenCount(contextLimit)}{' '}
          <span className="font-semibold text-orion-fg">({pct}%)</span>
        </span>
      </div>

      {/* Fill bar */}
      <div className="h-[3px] rounded-2 bg-orion-bg-tertiary overflow-hidden my-2">
        <div className={cn('h-full rounded-2', fillColor)} style={{ width: `${percentage}%` }} />
      </div>

      {/* Breakdown — real categories only (MCP/Memory/Skills split + plan limits
          need data sources not available yet; intentionally omitted, not faked) */}
      <div className="space-y-px">
        {rows.map((r) => (
          <div key={r.name} className="flex items-center py-[2px]">
            <span className={cn('w-1.5 h-1.5 rounded-2 mr-2 shrink-0', r.dot)} />
            <span className={cn('flex-1', r.muted ? 'text-orion-fg-faint' : 'text-orion-fg-subtle')}>{r.name}</span>
            <span className="w-12 text-right tabular-nums text-[10px] text-orion-fg-muted">{formatTokenCount(r.tokens)}</span>
            <span className="w-11 text-right tabular-nums text-[10px] font-semibold text-orion-fg-subtle">
              {formatPercent(r.tokens, contextLimit)}
            </span>
          </div>
        ))}
      </div>

      {/* Turn cost (real; cumulative session cost is a future addition) */}
      {breakdown && (
        <div className="flex items-center justify-between mt-2">
          <span className="text-orion-fg-subtle">Turn cost</span>
          <span className="tabular-nums font-medium text-orion-gold">{formatCost(breakdown.costUsd)}</span>
        </div>
      )}
    </div>
  )
}

export function ContextUsageBar({ inputTokens, breakdown }: ContextUsageBarProps) {
  if (inputTokens === 0) return null

  // TASK-004: prefer the engine-supplied window over the (possibly provider-
  // stripped) breakdown.model lookup.
  const contextLimit = breakdown?.contextWindow ?? getContextLimit(breakdown?.model ?? '')
  const percentage = useMemo(
    () => Math.min(100, (inputTokens / contextLimit) * 100),
    [inputTokens, contextLimit]
  )

  const isWarning = percentage > 75
  const isCritical = percentage > 90

  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger asChild>
          <div className="flex items-center gap-2 px-3 py-1 text-xs text-orion-fg-muted cursor-default">
            <div className="flex-1 h-1.5 bg-orion-bg-tertiary rounded-full overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-500 ${
                  isCritical ? 'bg-orion-error' : isWarning ? 'bg-orion-warning' : 'bg-orion-success'
                }`}
                style={{ width: `${percentage}%` }}
              />
            </div>
            <span className={isCritical ? 'text-orion-error' : isWarning ? 'text-orion-warning' : ''}>
              {Math.round(percentage)}%
            </span>
          </div>
        </TooltipTrigger>
        <TooltipContent
          side="bottom"
          align="center"
          className="p-3 text-xs max-w-xs"
        >
          <TooltipBody
            inputTokens={inputTokens}
            breakdown={breakdown}
          />
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}
