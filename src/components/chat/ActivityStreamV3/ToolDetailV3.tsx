'use client'

/**
 * ToolDetailV3 — Input / Output / Elapsed flat blocks (S2, chat-v3-subagent-streaming).
 *
 * The expanded tool detail is a stack of FLAT blocks:
 *   - bg-orion-bg-secondary, NO detail border, NO per-block divider line
 *   - 8px uppercase label (orion-fg-faint)
 *   - value = Inter prose (whitespace-preserved); mono only inside real <code>/<pre>
 * The 27px left indent is applied by the parent (ToolItemV3) via className.
 */

import { memo } from 'react'
import { cn } from '@/lib/utils'

export interface ToolDetailV3Props {
  /** Tool input (rendered as the "Input" block) */
  request?: string
  /** Tool output (rendered as the "Output" block) */
  response?: string
  /** Tool elapsed time in ms (rendered as the "Elapsed" block) */
  elapsedMs?: number
  className?: string
}

/** Pretty-print JSON when possible; otherwise show the raw string. */
function formatJson(str: string | undefined): string {
  if (!str) return ''
  try {
    return JSON.stringify(JSON.parse(str), null, 2)
  } catch {
    return str
  }
}

function formatElapsed(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`
}

const LABEL_CLASS =
  'text-[8px] font-semibold uppercase tracking-[0.06em] text-orion-fg-faint mb-0.5'
const VALUE_CLASS =
  'text-[10.5px] leading-[1.5] font-sans text-orion-fg-subtle whitespace-pre-wrap break-words overflow-x-auto'

export const ToolDetailV3 = memo(function ToolDetailV3({
  request,
  response,
  elapsedMs,
  className,
}: ToolDetailV3Props) {
  if (!request && !response && elapsedMs === undefined) {
    return null
  }

  return (
    // space-y-px = a hairline whitespace seam between flat blocks (NOT a border).
    <div className={cn('space-y-px', className)} data-testid="tool-detail-v3">
      {request && (
        <div className="bg-orion-bg-secondary px-2.5 py-[7px]" data-testid="tool-input">
          <div className={LABEL_CLASS}>Input</div>
          <div className={cn(VALUE_CLASS, 'max-h-[120px] overflow-y-auto')}>
            {formatJson(request)}
          </div>
        </div>
      )}

      {response && (
        <div className="bg-orion-bg-secondary px-2.5 py-[7px]" data-testid="tool-output">
          <div className={LABEL_CLASS}>Output</div>
          <div className={cn(VALUE_CLASS, 'max-h-[150px] overflow-y-auto')}>
            {formatJson(response)}
          </div>
        </div>
      )}

      {elapsedMs !== undefined && (
        <div className="bg-orion-bg-secondary px-2.5 py-[7px]" data-testid="tool-elapsed">
          <div className={LABEL_CLASS}>Elapsed</div>
          <div className={cn(VALUE_CLASS, 'tabular-nums')}>{formatElapsed(elapsedMs)}</div>
        </div>
      )}
    </div>
  )
})
