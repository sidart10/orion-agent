/**
 * SidebarNavItem Component
 * Story 1.4: Sidebar Column
 * Story 1.11: Laptop Breakpoint
 * Story 1.16: Focus States
 *
 * A navigation item for the GTD sidebar.
 * Implements keyboard navigation (NFR-5.1) and touch targets (44px minimum).
 *
 * Story 1.11 Additions:
 * - Collapsed mode with icon-only display
 * - Tooltip on hover showing label
 * - Maintains 44px touch targets in collapsed state
 *
 * Story 1.16 Additions:
 * - AC#1: 2px gold outline with 2px offset on keyboard focus
 * - AC#4: Focus-visible only (no focus ring on mouse click)
 * - AC#6: Arrow key navigation shows focus ring
 */

'use client'

import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import {
  Book,
  Inbox,
  Image as ImageIcon,
  LayoutGrid,
  LayoutList,
  Library,
  Clock,
  CalendarDays,
  Folder,
  Network,
  Radar,
  Settings,
  Store,
  Wand2,
  Zap,
  type LucideIcon,
} from 'lucide-react'

/**
 * Map of labels to their corresponding Lucide icons.
 *
 * LOCKED v3-10 nav icon set (TASK-002): Command Center=LayoutGrid, Library=Book,
 * Studio=Wand2, Automations=Zap, Gallery=Image, Marketplace=Store. Legacy
 * entries below are kept for safety (other callers).
 */
const ICON_MAP: Record<string, LucideIcon> = {
  // Locked v3-10 nav set
  'Command Center': LayoutGrid,
  Library: Book,
  Explore: Network,
  Studio: Wand2,
  Automations: Zap,
  Gallery: ImageIcon,
  Marketplace: Store,
  // Legacy entries (kept for safety)
  Resources: Library,
  Inbox: Inbox,
  Next: LayoutList,
  Waiting: Clock,
  Someday: CalendarDays,
  Projects: Folder,
  Settings: Settings,
  Radar: Radar,
}

export interface SidebarNavItemProps {
  /** Display label for the navigation item */
  label: string
  /** Optional count badge (hidden when 0 or undefined) */
  count?: number
  /** Whether this item is currently active */
  isActive?: boolean
  /** Whether sidebar is in collapsed (icon-only) mode */
  isCollapsed?: boolean
  /** Click handler */
  onClick?: () => void
  /** Whether the item is disabled (dimmed + non-clickable) */
  disabled?: boolean
}

export function SidebarNavItem({
  label,
  count,
  isActive,
  isCollapsed = false,
  onClick,
  disabled = false,
}: SidebarNavItemProps) {
  // Get the icon component for this label
  const Icon = ICON_MAP[label] || Folder

  // Base button content
  const buttonContent = (
    <button
      type="button"
      onClick={disabled ? undefined : onClick}
      disabled={disabled}
      aria-disabled={disabled || undefined}
      aria-current={isActive ? 'true' : undefined}
      aria-label={isCollapsed ? label : undefined}
      data-testid={`sidebar-nav-item-${label.toLowerCase()}`}
      className={cn(
        // Base layout — mockup .nav-item: flex, gap 9px, padding 6px 12px, my 1px
        'w-full flex items-center',
        // Collapsed mode: centered icon
        isCollapsed
          ? 'justify-center px-0 h-9'
          : 'gap-[9px] py-[6px] px-3 my-px',
        // Typography — 12px (text-xs token is 10px here), muted-subtle at rest (mockup --fg-3)
        'text-[13px] text-orion-fg-muted',
        // Disabled state
        disabled && 'opacity-40 cursor-not-allowed pointer-events-none',
        // Hover (mockup .nav-item:hover) — only when NOT disabled
        !disabled && 'hover:bg-orion-gold/[0.06] hover:text-orion-fg',
        // Group hover for icon color change
        'group',
        // Story 1.16: Focus-visible pattern (AC#1, AC#4, AC#6)
        // 2px gold outline with 2px offset, only on keyboard navigation
        'focus:outline-hidden',
        'focus-visible:outline focus-visible:outline-2 focus-visible:outline-orion-gold focus-visible:outline-offset-2',
        // Transition for smooth hover
        'transition-colors duration-100',
        // Active state - gold-soft fill + gold text + weight 500 (mockup
        // .nav-item.active) — NO left-border strip. Icon inherits via currentColor.
        !disabled && isActive && 'bg-orion-gold/15 text-orion-gold font-medium'
      )}
    >
      {/* Icon - always visible. 15px, opacity .9, inherits row color
          (currentColor: muted-subtle at rest, gold when active). */}
      <span
        className={cn(
          'flex items-center justify-center shrink-0',
          isCollapsed ? 'w-6 h-6' : 'w-[15px] h-[15px] opacity-90'
        )}
        data-testid={`${label.toLowerCase()}-icon`}
      >
        <Icon className="w-full h-full" aria-hidden="true" />
      </span>

      {/* Label - hidden when collapsed */}
      {!isCollapsed && (
        <span className="flex-1 text-left">{label}</span>
      )}

      {/* Count badge - hidden when collapsed or count is 0 */}
      {!isCollapsed && count !== undefined && count > 0 && (
        <Badge variant="default" size="sm" className="font-bold">
          {count}
        </Badge>
      )}
    </button>
  )

  // Wrap in tooltip when collapsed
  if (isCollapsed) {
    return (
      <Tooltip delayDuration={300}>
        <TooltipTrigger asChild>
          {buttonContent}
        </TooltipTrigger>
        <TooltipContent side="right" className="ml-2">
          <span>{label}</span>
          {disabled && <span className="ml-2 text-orion-fg-muted">Coming soon</span>}
          {!disabled && count !== undefined && count > 0 && (
            <span className="ml-2 text-orion-fg-muted">({count})</span>
          )}
        </TooltipContent>
      </Tooltip>
    )
  }

  return buttonContent
}
