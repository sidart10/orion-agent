/**
 * SessionTypeBadge Component
 * Story 3.15: Session Metadata Display
 *
 * Displays session type (Daily, Project, Inbox, Ad-hoc) with
 * Editorial Luxury styling. Uses subtle background colors.
 */

'use client'

import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'
import { Calendar, Folder, Inbox, MessageSquare } from 'lucide-react'
import type { SessionType } from '@/stores/sessionStore'

const badgeVariants = cva(
  [
    'inline-flex items-center gap-1',
    'px-1.5 py-0.5',
    'text-orion-2xs font-medium uppercase tracking-wide',
    'rounded-none', // Editorial Luxury
  ].join(' '),
  {
    variants: {
      type: {
        daily: 'bg-orion-primary-light text-orion-gold',
        project: 'bg-orion-blue/10 text-orion-blue',
        inbox: 'bg-orion-fg-subtle/10 text-orion-fg-muted',
        adhoc: 'bg-orion-surface text-orion-fg-muted',
      },
    },
    defaultVariants: {
      type: 'adhoc',
    },
  }
)

const typeIcons: Record<SessionType, React.ElementType> = {
  daily: Calendar,
  project: Folder,
  inbox: Inbox,
  adhoc: MessageSquare,
}

const typeLabels: Record<SessionType, string> = {
  daily: 'Daily',
  project: 'Project',
  inbox: 'Inbox',
  adhoc: 'Ad-hoc',
}

export interface SessionTypeBadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {
  /** Session type to display */
  type: SessionType
  /** Show icon alongside label */
  showIcon?: boolean
}

export function SessionTypeBadge({
  type,
  showIcon = true,
  className,
  ...props
}: SessionTypeBadgeProps) {
  const Icon = typeIcons[type]
  const label = typeLabels[type]

  return (
    <span
      className={cn(badgeVariants({ type }), className)}
      {...props}
    >
      {showIcon && <Icon className="w-3 h-3" aria-hidden="true" />}
      <span>{label}</span>
    </span>
  )
}
