/**
 * ContextCircle — v3-17 composer context-usage indicator
 *
 * Surface A port of `ContextUsageBar`: replaces the horizontal progress bar +
 * Radix tooltip with a 22px circle living inline in the composer's `.bar-ctrl`
 * strip. Displays the raw percentage; click opens a popup with the full token
 * breakdown (reuses `TooltipBody` from ContextUsageBar — SAME real data, no new
 * model/source invented). Hover shows a one-line summary.
 *
 * Data model is unchanged: `inputTokens` + `breakdown` flow from the XState
 * streaming machine (ChatColumn → ChatInput props). Derives `percentage` from
 * `inputTokens / getContextLimit(model)` exactly as ContextUsageBar did, so Pi
 * and Claude both render real context data (parity preserved).
 *
 * Scope (scope_refinements.F3): circle + % + hover tip + click popup reusing
 * TooltipBody ship now. The net-new "Plan %" bar and cross-session cost rows are
 * deferred — they need data sources not present today.
 */

'use client'

import { useState, useRef, useEffect, useMemo } from 'react'
import { cn } from '@/lib/utils'
import { getContextLimit } from '@/lib/models'
import { TooltipBody, type ContextTokenBreakdown } from './ContextUsageBar'
import { MenuShell, useDropDirection } from './ComposerMenu'
import { useChatSettingsStore } from '@/stores/chatSettingsStore'

export interface ContextCircleProps {
  inputTokens: number
  breakdown?: ContextTokenBreakdown | null
}

function formatTokenCount(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`
  return n.toLocaleString()
}

export function ContextCircle({ inputTokens, breakdown }: ContextCircleProps) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement | null>(null)
  const { dropUp, measure } = useDropDirection(ref, 260)
  const selectedModel = useChatSettingsStore((s) => s.selectedModel)

  // TASK-004: prefer the REAL context window the engine ran with, surfaced on the
  // `complete` event (breakdown.contextWindow). It pairs with the inputTokens it
  // was measured against and matches the engine exactly on BOTH Claude and Pi —
  // including the Pi case where breakdown.model is provider-stripped/null. Fall
  // back to the currently-selected model's catalog window (getModelInfo via
  // getContextLimit) when the event carried no window (old turn / restored session).
  const resolvedModel = selectedModel || breakdown?.model || ''
  const contextLimit = breakdown?.contextWindow ?? getContextLimit(resolvedModel)
  const percentage = useMemo(
    () => (inputTokens > 0 ? Math.min(100, (inputTokens / contextLimit) * 100) : 0),
    [inputTokens, contextLimit],
  )

  // Close popup on outside click — matches AgentPrefixPill convention.
  useEffect(() => {
    if (!open) return
    const onClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('mousedown', onClick)
    return () => window.removeEventListener('mousedown', onClick)
  }, [open])

  // No real context data yet (fresh chat / pre-first-turn) → render nothing,
  // identical to the old ContextUsageBar `inputTokens === 0 → null` behavior.
  if (inputTokens <= 0) return null

  const pct = Math.round(percentage)
  const state = percentage > 90 ? 'danger' : percentage > 75 ? 'warn' : 'ok'
  const stateCls =
    state === 'danger'
      ? 'text-orion-error border-orion-error/40 bg-orion-error/[0.04] hover:border-orion-error'
      : state === 'warn'
        ? 'text-orion-warning border-orion-warning/40 bg-orion-warning/[0.04] hover:border-orion-warning'
        : 'text-orion-success border-orion-success/40 bg-orion-success/[0.04] hover:border-orion-success'

  return (
    <div ref={ref} className="relative shrink-0 group/ctx" onMouseEnter={measure}>
      <button
        type="button"
        onClick={() => {
          if (!open) measure()
          setOpen((v) => !v)
        }}
        data-testid="context-usage-indicator"
        aria-label={`Context ${formatTokenCount(inputTokens)} of ${formatTokenCount(contextLimit)}, ${pct}% used. Click for breakdown.`}
        className={cn(
          'w-[22px] h-[22px] rounded-dot border-[1.5px]',
          'flex items-center justify-center',
          'text-[9px] font-semibold tabular-nums cursor-pointer',
          'transition-all duration-150',
          stateCls,
        )}
      >
        {pct}
      </button>

      {/* Hover one-liner — hidden while the click popup is open. */}
      {!open && (
        <span
          className={cn(
            'pointer-events-none absolute right-[-4px] z-50',
            dropUp ? 'bottom-[calc(100%_+_6px)]' : 'top-[calc(100%_+_6px)]',
            'whitespace-nowrap rounded-4 px-2.5 py-1.5',
            'bg-orion-bg-tertiary text-orion-fg-muted border border-orion-border',
            'text-[10px] shadow-[0_2px_8px_rgba(0,0,0,0.4)]',
            'opacity-0 group-hover/ctx:opacity-100 transition-opacity duration-150',
          )}
        >
          Context {formatTokenCount(inputTokens)} / {formatTokenCount(contextLimit)} ({pct}%)
        </span>
      )}

      {/* Click popup — Pattern-D popover form (default shell) with the full
          breakdown via the existing TooltipBody (real data). */}
      {open && (
        <div className={cn('absolute right-0 z-50', dropUp ? 'bottom-[calc(100%_+_8px)]' : 'top-[calc(100%_+_8px)]')}>
          <MenuShell minWidth={280} role="dialog" className="p-3 overflow-hidden">
            <TooltipBody inputTokens={inputTokens} breakdown={breakdown} model={resolvedModel} />
          </MenuShell>
        </div>
      )}
    </div>
  )
}
