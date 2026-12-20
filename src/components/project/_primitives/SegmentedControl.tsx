'use client'

/**
 * SegmentedControl — reusable enum picker (Status / Priority / Effort in Settings).
 *
 * Generic over a string value. .on option = orion-bg fill + fg + medium; the
 * goldActive variant golds the selected text (e.g. Status = in_progress).
 *
 * Foundation: TASK-001 (build-spec synth.progressPrimitives).
 */

import { cn } from '@/lib/utils'

export interface SegmentedOption<T extends string = string> {
  label: string
  value: T
}

export interface SegmentedControlProps<T extends string = string> {
  options: SegmentedOption<T>[]
  value: T
  onChange: (value: T) => void
  /** Gold the selected text (status-active emphasis). */
  goldActive?: boolean
  disabled?: boolean
  className?: string
}

export function SegmentedControl<T extends string = string>({
  options,
  value,
  onChange,
  goldActive = false,
  disabled = false,
  className,
}: SegmentedControlProps<T>) {
  return (
    <div
      role="radiogroup"
      className={cn(
        'rounded-6 inline-flex gap-0.5 border border-orion-border bg-orion-surface-elevated p-0.5',
        disabled && 'pointer-events-none opacity-50',
        className,
      )}
    >
      {options.map((opt) => {
        const on = opt.value === value
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => onChange(opt.value)}
            className={cn(
              'rounded-4 px-3 py-1.5 text-orion-sm transition-colors',
              on
                ? cn('bg-orion-bg font-medium', goldActive ? 'text-orion-gold' : 'text-orion-fg')
                : 'text-orion-fg-subtle hover:text-orion-fg-muted',
            )}
          >
            {opt.label}
          </button>
        )
      })}
    </div>
  )
}
