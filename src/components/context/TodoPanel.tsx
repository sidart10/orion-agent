/**
 * TodoPanel Component
 * Tasks section for the right sidebar.
 * Shows latest TodoWrite snapshot with progress bar and status icons.
 */

import { cn } from '@/lib/utils'
import { useTodoStore } from '@/stores/todoStore'
import { Icon } from '@iconify/react'

export interface TodoPanelProps {
  className?: string
}

export function TodoPanel({ className }: TodoPanelProps) {
  const items = useTodoStore((s) => s.items)

  const completedCount = items.filter((i) => i.status === 'completed').length
  const progressPercent = items.length === 0 ? 0 : Math.round((completedCount / items.length) * 100)

  return (
    <div className={className}>
      {/* Progress bar (mockup .tk-bar): 2px gold track */}
      <div className="flex items-center gap-[6px] px-3 pb-[6px]">
        <span className="flex-1 h-[2px] bg-orion-bg-tertiary overflow-hidden">
          <span
            data-testid="todo-progress-bar"
            className="block h-full bg-orion-gold transition-all duration-300"
            style={{ width: `${progressPercent}%` }}
          />
        </span>
        <span className="text-[9px] text-orion-fg-subtle">{progressPercent}%</span>
      </div>

      {/* Items or empty state */}
      {items.length === 0 ? (
        <p className="px-3 text-orion-2xs text-orion-fg-muted">No active tasks</p>
      ) : (
        <div className="flex flex-col">
          {items.map((item, index) => {
            const isDone = item.status === 'completed'
            const isActive = item.status === 'in_progress'
            return (
              // Key by stable content identity, not array index — a TodoWrite
              // snapshot can reorder/complete items, and index keys reconcile by
              // position (wrong-row transitions). Content is unique within a
              // snapshot; TodoItem has no id field (qual-004). data-testid stays
              // index-based for the existing test selectors.
              <div
                key={item.content}
                data-testid={`todo-item-${index}`}
                className="flex items-center gap-[6px] px-3 py-[3px] text-[10.5px]"
              >
                {/* Checkbox (mockup .tk-chk): 10px square, 1.5px border */}
                {item.status === 'pending' && (
                  <span
                    data-testid="todo-status-pending"
                    className="w-[10px] h-[10px] border-[1.5px] border-orion-fg-faint flex items-center justify-center shrink-0"
                  />
                )}
                {isActive && (
                  <span
                    data-testid="todo-status-in_progress"
                    className="w-[10px] h-[10px] border-[1.5px] border-orion-gold flex items-center justify-center shrink-0"
                  />
                )}
                {isDone && (
                  <span
                    data-testid="todo-status-completed"
                    className="w-[10px] h-[10px] border-[1.5px] border-orion-success bg-orion-success/[0.08] text-orion-success flex items-center justify-center shrink-0"
                  >
                    <Icon icon="lucide:check" className="w-[7px] h-[7px]" />
                  </span>
                )}

                {/* Text (mockup .tk-txt) */}
                <span
                  data-testid="todo-text"
                  className={cn(
                    'flex-1 truncate',
                    isActive && 'text-orion-fg-muted',
                    item.status === 'pending' && 'text-orion-fg-subtle',
                    isDone && 'line-through text-orion-fg-faint'
                  )}
                >
                  {isActive && item.activeForm ? item.activeForm : item.content}
                </span>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
