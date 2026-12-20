/**
 * AssigneeAvatar — circle + name encoding human-vs-agent (a DATA fact, not decor).
 *
 * Human: Cardo initial on surface-elevated, name in fg.
 * Agent: Inter 8.5px/600 GOLD initials on gold/12, name in fg-muted.
 * The gold treatment = "agent-owned" is the core visual distinction.
 *
 * Foundation: TASK-001 (build-spec synth.progressPrimitives).
 */

import { cn } from '@/lib/utils'

export interface AssigneeAvatarProps {
  type: 'human' | 'agent'
  initials: string
  name: string
  /** Diameter in px (default 16). */
  size?: number
  /** Render the avatar circle only (no name). */
  iconOnly?: boolean
  className?: string
}

export function AssigneeAvatar({ type, initials, name, size = 16, iconOnly = false, className }: AssigneeAvatarProps) {
  const isAgent = type === 'agent'
  return (
    <span className={cn('inline-flex items-center gap-1.5', className)}>
      <span
        style={{ width: size, height: size }}
        className={cn(
          'rounded-dot inline-flex shrink-0 items-center justify-center leading-none',
          isAgent
            ? 'bg-orion-gold/12 text-micro font-semibold text-orion-gold'
            : 'bg-orion-surface-elevated font-serif text-orion-xs text-orion-fg',
        )}
      >
        {initials}
      </span>
      {!iconOnly && (
        <span className={cn('text-orion-base', isAgent ? 'text-orion-fg-muted' : 'text-orion-fg')}>{name}</span>
      )}
    </span>
  )
}
