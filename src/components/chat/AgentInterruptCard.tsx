'use client'

/**
 * AgentInterruptCard — one inline interrupt banner (TASK-006, chat-v3 chunk-2).
 *
 * Presentational only. Mirrors the InterruptedWorkBanner anatomy (the shipped
 * sibling): /10-tinted status shell + full-strength status text + a single gold
 * action + a ghost dismiss. Used for the two app-DERIVED interrupt kinds —
 * "cron job failed" (warning) and "credits running low" (warning|error).
 *
 * AI-WITH-YOU: exactly ONE gold action per card (the user's next move);
 * everything else is ghost. Provenance (which job / the actual numbers) is
 * passed in by the container and rendered in `detail` + `meter`.
 *
 * Design: status-bg = token at /10 with full-strength text (orion-design-tokens
 * + orion-component-standards Rule 5). Static class lookup (SEVERITY_STYLES) —
 * never build `bg-orion-${sev}` dynamically; Tailwind v4 would silently drop it.
 */

import type { ReactNode } from 'react'
import { X } from 'lucide-react'

export type InterruptSeverity = 'warning' | 'error'

export interface InterruptAction {
  label: string
  /** 'primary' renders as the single gold action; 'secondary' is ghost. Exactly one 'primary' per card. */
  kind: 'primary' | 'secondary'
  onClick: () => void
}

export interface InterruptMeter {
  used: number
  included: number
  /** remaining percent (0–100) */
  remainingPct: number
  /** optional refill date string; omitted rather than fabricated when unknown */
  refill?: string | null
}

interface AgentInterruptCardProps {
  severity: InterruptSeverity
  icon: ReactNode
  title: string
  detail: string
  meter?: InterruptMeter
  actions: InterruptAction[]
  onDismiss: () => void
  testId?: string
}

const SEVERITY_STYLES: Record<InterruptSeverity, { shell: string; text: string; bar: string }> = {
  warning: {
    shell: 'bg-orion-warning/10 border-orion-warning/20',
    text: 'text-orion-warning',
    bar: 'bg-orion-warning',
  },
  error: {
    shell: 'bg-orion-error/10 border-orion-error/20',
    text: 'text-orion-error',
    bar: 'bg-orion-error',
  },
}

export function AgentInterruptCard({
  severity,
  icon,
  title,
  detail,
  meter,
  actions,
  onDismiss,
  testId,
}: AgentInterruptCardProps) {
  const s = SEVERITY_STYLES[severity]
  const usedPct = meter && meter.included > 0 ? Math.min(100, Math.max(0, (meter.used / meter.included) * 100)) : 0

  return (
    <div
      className={`px-4 py-3 border ${s.shell} flex items-start gap-3 animate-in fade-in duration-300`}
      data-testid={testId}
    >
      <span className={`mt-0.5 flex-shrink-0 ${s.text}`} aria-hidden>
        {icon}
      </span>

      <div className="flex-1 min-w-0">
        <div className={`text-sm font-semibold ${s.text}`}>{title}</div>
        <div className="text-xs text-orion-fg-muted mt-0.5">{detail}</div>

        {meter && (
          <div className="mt-2 max-w-[280px]">
            <div className="flex items-center justify-between text-[11px]">
              <span className="text-orion-fg-muted">
                {meter.used.toLocaleString()} of {meter.included.toLocaleString()} credits
              </span>
              <span className={s.text}>{meter.remainingPct.toFixed(meter.remainingPct < 10 ? 1 : 0)}% left</span>
            </div>
            <div className="h-1 mt-1 bg-orion-bg-tertiary">
              <div className={`h-full ${s.bar}`} style={{ width: `${usedPct}%` }} />
            </div>
            {meter.refill && (
              <div className="text-[11px] text-orion-fg-muted mt-1">Refills {meter.refill}</div>
            )}
          </div>
        )}
      </div>

      <div className="flex items-center gap-1 flex-shrink-0">
        {actions.map((a) =>
          a.kind === 'primary' ? (
            <button
              key={a.label}
              type="button"
              onClick={a.onClick}
              className="px-3 py-1 bg-orion-gold text-[#1A1A1A] text-xs font-medium hover:opacity-90 transition-opacity"
            >
              {a.label}
            </button>
          ) : (
            <button
              key={a.label}
              type="button"
              onClick={a.onClick}
              className="px-2 py-1 text-xs font-medium text-orion-fg-muted hover:text-orion-fg transition-colors"
            >
              {a.label}
            </button>
          ),
        )}
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss"
          className="ml-0.5 p-1 text-orion-fg-subtle hover:text-orion-fg-muted transition-colors"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    </div>
  )
}
