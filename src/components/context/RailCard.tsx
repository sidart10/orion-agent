/**
 * RailCard — shared collapsible card primitive for the right-rail surfaces
 * (mockup .card / .card-head / .card-body).
 *
 * Consumed by BOTH ContextSidebar (chat rail) and ProjectContextSidebar
 * (project rail) so the v3-21 separated-card system renders ONE primitive
 * across the rails — no inline re-implementations and no chevron divergence
 * (always the lucide ChevronDown, never a literal `▾` glyph).
 *
 * Extracted from ContextSidebar.tsx where it was module-private, which had
 * forced ProjectContextSidebar to hand-roll the same chrome 3× and already
 * diverge. See review SYS-1 (arch-001 / qual-002 / main-001 / main-004 /
 * main-008).
 */

'use client'

import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { ChevronDown } from 'lucide-react'

export interface RailCardProps {
  label: string
  /** card-count chrome (mockup .card-count); omit to hide */
  count?: string
  collapsed: boolean
  onToggle: () => void
  /** mockup .card.flex-fill — grows to fill remaining rail height */
  flexFill?: boolean
  bodyClassName?: string
  children: ReactNode
}

export function RailCard({
  label,
  count,
  collapsed,
  onToggle,
  flexFill,
  bodyClassName,
  children,
}: RailCardProps) {
  return (
    <div
      className={cn(
        // mockup .card: surface bg + hairline border + 8px radius
        'bg-orion-surface border border-orion-border rounded-card overflow-hidden shrink-0',
        flexFill && 'flex-1 min-h-0 flex flex-col',
      )}
    >
      {/* card-head (mockup .card-head): clickable, toggles collapse */}
      <button
        type="button"
        onClick={onToggle}
        className="w-full flex items-center gap-2 px-3 py-[10px] cursor-pointer hover:bg-white/[0.015] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-orion-gold/40"
      >
        <span className="flex-1 text-left text-[10px] font-semibold tracking-[0.08em] uppercase text-orion-fg-subtle">
          {label}
        </span>
        {count !== undefined && (
          <span className="text-[9px] text-orion-fg-faint">{count}</span>
        )}
        {/* card-chev (mockup .card-chev): rotate -90deg when collapsed */}
        <ChevronDown
          className={cn(
            'w-[7px] h-[7px] text-orion-fg-faint transition-transform shrink-0',
            collapsed && '-rotate-90',
          )}
        />
      </button>

      {/* card-body (mockup .card-body): hidden when collapsed */}
      {!collapsed && (
        <div
          className={cn(
            'pb-[6px] overflow-y-auto',
            flexFill && 'flex-1 min-h-0',
            bodyClassName,
          )}
        >
          {children}
        </div>
      )}
    </div>
  )
}
