'use client'

/**
 * UnverifiedOptIn — the explicit "I understand this source isn't verified" checkbox
 * that gates the unverified-GitHub install (sets `allowUnverifiedSource: true`).
 *
 * This is the user-owned seam for an unverified install: the gold "Install anyway"
 * action stays disabled until this is checked. The checkbox itself is NEUTRAL —
 * gold is reserved for the confirm action, never the checkbox (provenance, not
 * danger). NO red.
 *
 * @module components/marketplace/install-dialog/UnverifiedOptIn
 */

import { cn } from '@/lib/utils'
import { CheckIcon } from './dialog-icons'

interface UnverifiedOptInProps {
  checked: boolean
  onChange: (checked: boolean) => void
  /** Label text. Default matches the mockup. */
  label?: string
  className?: string
}

export function UnverifiedOptIn({
  checked,
  onChange,
  label = "I understand this source isn't verified",
  className,
}: UnverifiedOptInProps) {
  return (
    <label
      className={cn(
        'mr-auto flex cursor-pointer select-none items-start gap-2.5',
        className,
      )}
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="sr-only"
      />
      <span
        aria-hidden="true"
        className={cn(
          'mt-px flex h-4 w-4 shrink-0 items-center justify-center rounded-4 border',
          checked
            ? 'border-orion-fg-subtle bg-orion-bg-tertiary text-orion-fg'
            : 'border-orion-border bg-orion-bg-tertiary text-transparent',
        )}
      >
        <CheckIcon className="text-[11px]" />
      </span>
      <span className="text-[12px] leading-[1.45] text-orion-fg-muted">{label}</span>
    </label>
  )
}
