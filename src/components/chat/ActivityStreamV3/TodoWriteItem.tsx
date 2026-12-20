'use client'

/**
 * TodoWriteItem Component
 *
 * Special display for TodoWrite tool calls.
 * Shows checklist icon and "view in sidebar" link.
 */

import { memo } from 'react'
import { ListChecks } from 'lucide-react'
import { cn } from '@/lib/utils'

export interface TodoWriteItemProps {
  /** Number of items in the todo list */
  itemCount: number
  className?: string
}

/**
 * TodoWriteItem - TodoWrite tool indicator
 *
 * Shows a checklist icon, item count, and optional sidebar link.
 */
export const TodoWriteItem = memo(function TodoWriteItem({
  itemCount,
  className,
}: TodoWriteItemProps) {
  return (
    <div
      className={cn('flex items-center gap-2 py-1', className)}
      data-testid="todo-write-item"
    >
      <div className="w-5 h-5 bg-orion-gold/10 rounded flex items-center justify-center">
        <ListChecks className="w-3 h-3 text-orion-gold" />
      </div>
      <span className="text-orion-sm text-orion-fg-muted">
        Updated task list
      </span>
      <span className="text-orion-xs text-orion-fg-subtle">
        - {itemCount} item{itemCount !== 1 ? 's' : ''}
      </span>
    </div>
  )
})
