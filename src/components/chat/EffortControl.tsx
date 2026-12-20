/**
 * EffortControl — composer ctrl-strip effort selector.
 *
 * Replaces the prior click-to-cycle button with a Pattern-B menu picker
 * (ComposerMenu.tsx): the dots+label trigger opens a menu of Low/Medium/High/Max
 * with a gold ✓ on the current level. Reads/writes chatSettingsStore.effort.
 */

'use client'

import { useState } from 'react'
import { cn } from '@/lib/utils'
import { useChatSettingsStore, EFFORT_OPTIONS, type EffortLevel } from '@/stores/chatSettingsStore'
import { MenuShell, MenuHeader, MenuItem, usePopoverDismiss, useDropDirection } from './ComposerMenu'

/**
 * Ascending-bar level meter (signal-strength style) — replaces the old row of
 * 4 equal dots, which read like an ellipsis ("...") before the label. Bars rise
 * left→right; `onCount` are lit by level (max = gold, lower = subtle); the rest
 * are faint. Inline sizes so the arbitrary heights render reliably (the dev
 * Tailwind cache doesn't hot-add novel `h-[Npx]` utilities).
 */
function EffortMeter({ effort }: { effort: EffortLevel }) {
  const onCount = effort === 'low' ? 1 : effort === 'medium' ? 2 : effort === 'high' ? 3 : 4
  const isMax = effort === 'max'
  return (
    <span className="inline-flex items-end gap-0.5 mr-1.5" aria-hidden="true">
      {[0, 1, 2, 3].map((i) => (
        <span
          key={i}
          style={{ width: 2, height: 3 + i * 2, borderRadius: 1 }}
          className={i < onCount ? (isMax ? 'bg-orion-gold' : 'bg-orion-fg-subtle') : 'bg-orion-fg-faint'}
        />
      ))}
    </span>
  )
}

export function EffortControl({ className, disabled }: { className?: string; disabled?: boolean }) {
  const effort = useChatSettingsStore((s) => s.effort)
  const setEffort = useChatSettingsStore((s) => s.setEffort)
  const [open, setOpen] = useState(false)
  const ref = usePopoverDismiss(open, () => setOpen(false))
  const { dropUp, measure } = useDropDirection(ref, 190)

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        data-testid="effort-selector"
        disabled={disabled}
        onClick={() => {
          if (!open) measure()
          setOpen((v) => !v)
        }}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Effort: ${effort}. Click to change.`}
        className={cn(
          className,
          'inline-flex items-center',
          effort === 'max' ? 'text-orion-gold' : 'text-orion-fg-faint hover:text-orion-fg-subtle',
        )}
      >
        <EffortMeter effort={effort} />
        {effort}
      </button>
      {open && (
        <div className={cn('absolute left-0 z-50', dropUp ? 'bottom-[calc(100%_+_8px)]' : 'top-[calc(100%_+_8px)]')}>
          <MenuShell minWidth={240}>
            <MenuHeader label="Effort" />
            {EFFORT_OPTIONS.map((o) => (
              <MenuItem
                key={o.id}
                label={o.label}
                selected={o.id === effort}
                onSelect={() => {
                  setEffort(o.id)
                  setOpen(false)
                }}
              />
            ))}
          </MenuShell>
        </div>
      )}
    </div>
  )
}
