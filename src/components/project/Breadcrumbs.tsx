/**
 * Breadcrumbs — the project hero crumb trail ("Projects / <name>").
 *
 * Extracted from ProjectHeader (TASK-001 subtask 6). 11px; the last crumb is the
 * current page (fg-muted), earlier crumbs are fg-subtle and clickable. Separators
 * are fg-faint slashes (no decorative hairlines — whitespace + the trail carry it).
 */

import { cn } from '@/lib/utils'

export interface Crumb {
  label: string
  onClick?: () => void
}

export interface BreadcrumbsProps {
  items: Crumb[]
  className?: string
}

export function Breadcrumbs({ items, className }: BreadcrumbsProps) {
  return (
    <nav aria-label="Breadcrumb" className={cn('flex items-center gap-1.5 text-orion-xs', className)}>
      {items.map((item, i) => {
        const last = i === items.length - 1
        return (
          <span key={i} className="flex items-center gap-1.5">
            {i > 0 && (
              <span className="text-orion-fg-faint" aria-hidden="true">
                /
              </span>
            )}
            {item.onClick && !last ? (
              <button
                type="button"
                onClick={item.onClick}
                className="text-orion-fg-subtle transition-colors hover:text-orion-fg-muted"
              >
                {item.label}
              </button>
            ) : (
              <span className={cn('truncate', last ? 'text-orion-fg-muted' : 'text-orion-fg-subtle')}>
                {item.label}
              </span>
            )}
          </span>
        )
      })}
    </nav>
  )
}
