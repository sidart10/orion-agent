/**
 * ComposerMenu — shared popover primitives for the chat-bar control strip.
 *
 * Implements Pattern B (menu picker) + the Pattern D (popover form) shell:
 * bg-tertiary surface, border-strong, 12px radius, the canonical multi-layer
 * shadow. Used by the Model / Effort /
 * Mode controls and the Context gauge so every composer control opens a popover
 * in one consistent Orion style.
 *
 * NO_LINES: grouping is done with uppercase section labels + whitespace — NO
 * divider hairlines (per the global directive; popover dividers were called out
 * explicitly). The only borders are the shell's containment outline.
 */

'use client'

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { cn } from '@/lib/utils'

/** Canonical popover shadow (dark). */
export const POPOVER_SHADOW =
  'shadow-[0_10px_38px_rgba(0,0,0,0.55),0_1px_3px_rgba(0,0,0,0.4),0_0_0_1px_rgba(255,255,255,0.04)]'

/** Pattern B/D shell. Floats above its anchor (caller positions it). */
export function MenuShell({
  children,
  className,
  minWidth = 220,
  role = 'menu',
}: {
  children: ReactNode
  className?: string
  minWidth?: number
  role?: string
}) {
  return (
    <div
      role={role}
      style={{ minWidth }}
      className={cn(
        'rounded-12 bg-orion-bg-tertiary border border-orion-border-strong py-1.5',
        POPOVER_SHADOW,
        className,
      )}
    >
      {children}
    </div>
  )
}

/** Uppercase section label (replaces divider-based grouping per NO_LINES). */
export function MenuHeader({ label, kbd }: { label: string; kbd?: string }) {
  return (
    <div className="flex items-center justify-between px-3.5 pt-2 pb-1.5 text-[10px] font-semibold tracking-[0.1em] uppercase text-orion-fg-faint">
      <span>{label}</span>
      {kbd && (
        <span className="text-[10px] font-normal tracking-normal normal-case text-orion-fg-subtle">
          {kbd}
        </span>
      )}
    </div>
  )
}

export interface MenuItemProps {
  label: ReactNode
  selected?: boolean
  /** numeric quick-key shown right-aligned (Pattern B) */
  num?: string
  /** secondary line under the label */
  description?: ReactNode
  /** right-aligned meta (e.g. context window) */
  meta?: ReactNode
  disabled?: boolean
  onSelect?: () => void
  testId?: string
}

/**
 * Pattern B row: gold ✓ when selected, label (+ optional description), and an
 * optional numeric quick-key / meta on the right. Hover = neutral tint (never
 * gold — the popover spec says "hover: bg-3, not gold").
 */
export function MenuItem({
  label,
  selected,
  num,
  description,
  meta,
  disabled,
  onSelect,
  testId,
}: MenuItemProps) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={!!selected}
      disabled={disabled}
      data-testid={testId}
      onClick={onSelect}
      className={cn(
        'w-full flex items-center gap-2.5 px-3 py-1.5 text-left select-none transition-colors',
        'text-orion-fg hover:bg-white/[0.04]',
        disabled && 'opacity-40 cursor-not-allowed hover:bg-transparent',
      )}
    >
      <span
        aria-hidden="true"
        className={cn('w-3 shrink-0 text-[11px] leading-none', selected ? 'text-orion-gold' : 'text-transparent')}
      >
        ✓
      </span>
      <span className="flex-1 min-w-0">
        <span className="block text-[12px] leading-tight truncate">{label}</span>
        {description && (
          <span className="block text-[10px] text-orion-fg-faint truncate mt-px">{description}</span>
        )}
      </span>
      {meta && <span className="shrink-0 text-[10px] text-orion-fg-subtle tabular-nums">{meta}</span>}
      {num && <span className="shrink-0 w-3 text-right text-[10px] text-orion-fg-subtle">{num}</span>}
    </button>
  )
}

/** Manages outside-click + Escape dismissal for a popover anchored to the returned ref. */
export function usePopoverDismiss(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!open) return
    const onClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('mousedown', onClick)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('mousedown', onClick)
      window.removeEventListener('keydown', onKey)
    }
  }, [open, onClose])
  return ref
}

/**
 * Auto-flip direction for composer popovers.
 *
 * Composer menus PREFER to open DOWNWARD and flip UP only when there isn't room
 * below the trigger. This makes them fall down on the launchpad (composer sits
 * high in a scroll container with ample room below — an upward menu would clip
 * past the container's unreachable top) and open up in the bottom-docked chat
 * (the bar hugs the viewport bottom, so `neededPx` doesn't fit below).
 *
 * At OPEN time, measure the space between the trigger's bottom and the viewport
 * bottom; open up only when the menu's height (`neededPx`) does NOT fit there.
 * Call `measure()` in the trigger's onClick BEFORE toggling `open` — a per-render
 * measure would race the menu's own mount/layout shift.
 */
export function useDropDirection(
  ref: { readonly current: HTMLElement | null },
  neededPx: number,
): { dropUp: boolean; measure: () => void } {
  const [dropUp, setDropUp] = useState(true)
  const measure = useCallback(() => {
    const el = ref.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const spaceBelow = window.innerHeight - rect.bottom
    setDropUp(spaceBelow < neededPx)
  }, [ref, neededPx])
  return { dropUp, measure }
}
