/**
 * DateChip — Custom calendar popover for date picking.
 *
 * Extracted from InlineTaskForm for shared use across command center.
 * Opens downward by default (configurable via `direction` prop).
 * Monday-first, Orion design tokens, no library deps.
 *
 * Plan: MC-C (task detail)
 */

'use client'

import { useState, useRef, useEffect } from 'react'
import { cn } from '@/lib/utils'
import { localDateString } from '@/lib/calendar-utils'

const DAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']

function getDaysInMonth(year: number, month: number): Date[] {
  const days: Date[] = []
  const d = new Date(year, month, 1)
  while (d.getMonth() === month) {
    days.push(new Date(d))
    d.setDate(d.getDate() + 1)
  }
  return days
}

interface DateChipProps {
  value: string
  onChange: (v: string) => void
  /** 'up' opens above trigger, 'down' opens below */
  direction?: 'up' | 'down'
  /** Alignment relative to trigger */
  align?: 'left' | 'right'
  /** Extra classes for the trigger (e.g. overdue/soon tone color overrides). */
  triggerClassName?: string
}

export function DateChip({ value, onChange, direction = 'down', align = 'right', triggerClassName }: DateChipProps) {
  const [open, setOpen] = useState(false)
  const [viewDate, setViewDate] = useState(() => value ? new Date(value + 'T00:00:00') : new Date())
  const containerRef = useRef<HTMLDivElement>(null)

  // Close on outside click
  useEffect(() => {
    if (!open) return
    function onPointerDown(e: PointerEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  const year = viewDate.getFullYear()
  const month = viewDate.getMonth()
  const days = getDaysInMonth(year, month)
  const firstDayOffset = (days[0].getDay() + 6) % 7
  // LOCAL date strings, never toISOString — UTC conversion shifts a day back in
  // negative-offset timezones (picking "Jun 12" would store "Jun 11").
  const today = localDateString()
  const monthLabel = viewDate.toLocaleDateString('en-US', { month: '2-digit', year: 'numeric' })

  const prevMonth = () => setViewDate(new Date(year, month - 1, 1))
  const nextMonth = () => setViewDate(new Date(year, month + 1, 1))

  const selectDay = (d: Date) => {
    onChange(localDateString(d))
    setOpen(false)
  }

  const displayLabel = value
    ? new Date(value + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
    : 'None'

  const positionClasses = [
    direction === 'up' ? 'bottom-full mb-1' : 'top-full mt-1',
    align === 'right' ? 'right-0' : 'left-0',
  ].join(' ')

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={cn('text-xs text-orion-fg flex items-center gap-1 cursor-pointer', triggerClassName)}
      >
        {displayLabel}
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none" className="text-orion-fg-muted shrink-0">
          <rect x="0.5" y="1.5" width="9" height="8" rx="1" stroke="currentColor" strokeWidth="0.8" />
          <line x1="0.5" y1="3.5" x2="9.5" y2="3.5" stroke="currentColor" strokeWidth="0.8" />
          <line x1="3" y1="0.5" x2="3" y2="2.5" stroke="currentColor" strokeWidth="0.8" strokeLinecap="round" />
          <line x1="7" y1="0.5" x2="7" y2="2.5" stroke="currentColor" strokeWidth="0.8" strokeLinecap="round" />
        </svg>
      </button>

      {open && (
        <div className={`absolute ${positionClasses} bg-orion-surface border border-orion-border shadow-luxury z-[100] p-2 w-[200px]`}>
          {/* Month nav */}
          <div className="flex items-center justify-between mb-2">
            <button type="button" onClick={prevMonth} className="text-orion-fg hover:text-orion-gold text-sm px-1.5 py-0.5">‹</button>
            <span className="text-xs font-medium text-orion-fg">{monthLabel}</span>
            <button type="button" onClick={nextMonth} className="text-orion-fg hover:text-orion-gold text-sm px-1.5 py-0.5">›</button>
          </div>
          {/* Day headers */}
          <div className="grid grid-cols-7 gap-0 mb-1">
            {DAYS.map((d) => (
              <span key={d} className="text-center text-[9px] text-orion-fg-subtle font-medium">{d}</span>
            ))}
          </div>
          {/* Day grid */}
          <div className="grid grid-cols-7 gap-0">
            {Array.from({ length: firstDayOffset }).map((_, i) => (
              <span key={`pad-${i}`} />
            ))}
            {days.map((d) => {
              const iso = localDateString(d)
              const isSelected = iso === value
              const isToday = iso === today
              return (
                <button
                  key={iso}
                  type="button"
                  onClick={() => selectDay(d)}
                  className={[
                    'text-center text-[10px] py-1 transition-colors cursor-pointer',
                    isSelected
                      ? 'bg-orion-gold text-[#1A1A1A] font-medium'
                      : isToday
                        ? 'text-orion-gold font-medium hover:bg-orion-gold/10'
                        : 'text-orion-fg-muted hover:bg-orion-gold/[0.06] hover:text-orion-fg',
                  ].join(' ')}
                >
                  {d.getDate()}
                </button>
              )
            })}
          </div>
          {/* Quick actions */}
          <div className="flex items-center justify-between mt-2 pt-1.5 border-t border-orion-border-subtle">
            <button type="button" onClick={() => selectDay(new Date())} className="text-[9px] text-orion-gold hover:underline">Today</button>
            {value && (
              <button type="button" onClick={() => { onChange(''); setOpen(false) }} className="text-[9px] text-orion-fg-subtle hover:text-orion-fg-muted">Clear</button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
