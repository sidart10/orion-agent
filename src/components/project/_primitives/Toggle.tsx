'use client'

/**
 * Toggle — 34×19 pill switch (Settings → Automations enable).
 *
 * Off: surface-elevated track + fg-subtle knob. On: gold/12 track + gold/40
 * border + gold knob, knob slides +15px. CSS transition only (no motion lib).
 *
 * Foundation: TASK-001 (build-spec synth.progressPrimitives).
 */

import { cn } from '@/lib/utils'

export interface ToggleProps {
  checked: boolean
  onChange: (checked: boolean) => void
  disabled?: boolean
  'aria-label'?: string
  className?: string
}

export function Toggle({ checked, onChange, disabled = false, className, ...rest }: ToggleProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={rest['aria-label']}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'rounded-pill relative inline-flex h-[19px] w-[34px] shrink-0 items-center border transition-colors duration-150',
        checked ? 'border-orion-gold/40 bg-orion-gold/12' : 'border-orion-border bg-orion-surface-elevated',
        disabled && 'cursor-not-allowed opacity-50',
        className,
      )}
    >
      <span
        className={cn(
          'rounded-dot pointer-events-none absolute left-[2px] h-[13px] w-[13px] transition-transform duration-150',
          checked ? 'translate-x-[15px] bg-orion-gold' : 'translate-x-0 bg-orion-fg-subtle',
        )}
      />
    </button>
  )
}
