'use client'

/**
 * RowActionsMenu
 *
 * Shared hover-reveal "3-dot" actions menu for entity rows. Wraps the existing
 * `DropdownMenu` primitive so every entity row (session / project / area /
 * resource / contact / media) gets identical hover timing, trigger positioning,
 * and menu placement — one source of truth instead of N copy-pasted markups.
 *
 * Behavior:
 * - The 3-dot trigger (`lucide` MoreHorizontal) sits top-right of the wrapped
 *   children, `opacity-0` by default and `group-hover:opacity-100` over a 120ms
 *   transition. It does NOT use `display:none`, so keyboard focus is preserved.
 * - `focus-visible` on the trigger also reveals it, so keyboard users can find
 *   it without a mouse.
 * - While the menu is open the trigger stays visible regardless of hover.
 * - Works for both dense rows (sessions, contacts) and card layouts (media):
 *   the children render untouched; only an absolutely-positioned trigger is
 *   overlaid in the top-right corner.
 *
 * Built on `DropdownMenu` (src/components/ui/dropdown-menu.tsx) — no duplicate
 * menu library is imported. `RowAction` is mapped onto `DropdownMenuItem`:
 *   - `variant: 'destructive'`  -> DropdownMenu `variant: 'danger'`
 *   - `disabled` actions are rendered but their `onClick` is a no-op
 *   - `icon` (a ReactNode) is wrapped so it satisfies DropdownMenu's
 *     `ComponentType<{ className?: string }>` icon slot
 *
 * @see src/components/ui/dropdown-menu.tsx — the underlying menu primitive
 * @see src/components/session/SessionListItem.tsx — the original hover pattern
 */

import { useMemo, useState, type ReactNode } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { cn } from '@/lib/utils'
import { DropdownMenu, type DropdownMenuItem } from './dropdown-menu'

export interface RowAction {
  /** Stable identifier — used as the React key for the menu item. */
  id: string
  /** Visible menu-item label. */
  label: string
  /** Optional leading icon (any ReactNode — e.g. a `lucide` element). */
  icon?: ReactNode
  /** Invoked when the item is selected. */
  onClick: () => void
  /** `'destructive'` styles the item with the Orion error token. */
  variant?: 'default' | 'destructive'
  /** When true the item is rendered but its `onClick` does not fire. */
  disabled?: boolean
  /** When true the menu stays open after this item is selected. */
  keepMenuOpen?: boolean
}

export interface RowActionsMenuProps {
  /** The actions shown in the dropdown. */
  actions: RowAction[]
  /** The row / card content the menu is attached to. */
  children: ReactNode
  /** Extra classes for the 3-dot trigger button. */
  triggerClassName?: string
  /** Extra classes for the `group`/`relative` wrapper. */
  className?: string
}

/**
 * Adapts a `RowAction.icon` (ReactNode) to the `ComponentType<{ className }>`
 * slot that `DropdownMenuItem` expects. The supplied node is rendered inside a
 * span carrying the className so sizing stays consistent with native icons.
 */
function asIconComponent(
  icon: ReactNode,
): DropdownMenuItem['icon'] | undefined {
  if (icon == null || icon === false) return undefined
  return function RowActionIcon({ className }: { className?: string }) {
    return (
      <span className={cn('inline-flex items-center justify-center', className)}>
        {icon}
      </span>
    )
  }
}

export function RowActionsMenu({
  actions,
  children,
  triggerClassName,
  className,
}: RowActionsMenuProps) {
  const [menuOpen, setMenuOpen] = useState(false)

  // Map RowAction[] -> DropdownMenuItem[] once per actions change.
  const items = useMemo<DropdownMenuItem[]>(
    () =>
      actions.map((action) => ({
        label: action.label,
        icon: asIconComponent(action.icon),
        variant: action.variant === 'destructive' ? 'danger' : 'default',
        onClick: () => {
          // Disabled items render but never fire.
          if (action.disabled) return
          action.onClick()
          // Keep the menu open for actions that opted in (Radix would
          // otherwise close on select — the controlled state re-opens it).
          if (action.keepMenuOpen) setMenuOpen(true)
        },
      })),
    [actions],
  )

  // Nothing to attach a menu to — render the row untouched.
  if (actions.length === 0) {
    return <div className={cn('relative', className)}>{children}</div>
  }

  return (
    <div className={cn('group relative', className)}>
      {children}

      {/*
        3-dot trigger — top-right overlay. opacity-0 by default, revealed on
        group-hover OR when focus-visible lands on it, OR while the menu is
        open. transition-opacity at 120ms. NOT display:none — focus preserved.
      */}
      <div
        className={cn(
          'absolute top-1 right-1 z-10 transition-opacity duration-[120ms]',
          menuOpen
            ? 'opacity-100'
            : 'opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto focus-within:opacity-100 focus-within:pointer-events-auto',
        )}
      >
        <DropdownMenu
          open={menuOpen}
          onOpenChange={setMenuOpen}
          align="right"
          side="bottom"
          sideOffset={4}
          trigger={
            <button
              type="button"
              aria-label="Row actions"
              className={cn(
                'p-1 flex items-center justify-center',
                'text-orion-fg-muted hover:text-orion-fg transition-colors',
                'focus-visible:opacity-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-orion-gold focus-visible:outline-offset-1',
                triggerClassName,
              )}
              onClick={(e) => {
                // Don't let a row-level click handler also fire.
                e.stopPropagation()
              }}
            >
              <MoreHorizontal className="w-3.5 h-3.5" />
            </button>
          }
          items={items}
        />
      </div>
    </div>
  )
}
