import * as React from 'react'
import { cn } from '@/lib/utils'

/**
 * AgentDot — Editorial Luxury Design System (CANONICAL §6 .agent-dot +
 * orion.design.md agent-dot token).
 *
 * A small colored circle used to mark agent presence / status. Defaults to the
 * agent-purple identity token (#8b7ec8) at the spec size of 8px. The `.rounded-dot`
 * carve-out makes it render circular despite the global radius:0 reset.
 *
 * Color comes from an orion-* token (or a CSS var) — pass a status variant via the
 * `variant` prop, or an explicit token CSS var via `color`. 0 raw Tailwind colors.
 */

/** orion.design.md agent identity token (agent-purple). */
const AGENT_PURPLE = '#8b7ec8'

const VARIANT_VAR: Record<string, string> = {
  agent: AGENT_PURPLE,
  active: 'var(--orion-success)',
  running: 'var(--orion-gold)',
  error: 'var(--orion-error)',
  muted: 'var(--orion-fg-muted)',
}

export type AgentDotVariant = keyof typeof VARIANT_VAR

export interface AgentDotProps
  extends Omit<React.HTMLAttributes<HTMLSpanElement>, 'color'> {
  /** Status variant mapping to an orion-* token (agent-purple default). */
  variant?: AgentDotVariant
  /** Explicit color override (token CSS var or hex) — wins over `variant`. */
  color?: string
  /** Diameter in px. Spec token = 8 (CANONICAL §6 uses 6). @default 8 */
  size?: number
}

const AgentDot = React.forwardRef<HTMLSpanElement, AgentDotProps>(
  ({ className, variant = 'agent', color, size = 8, style, ...props }, ref) => (
    <span
      ref={ref}
      aria-hidden="true"
      // .rounded-dot beats the global radius:0 reset (carve-out — see globals.css)
      className={cn('inline-block shrink-0 rounded-dot', className)}
      style={{
        width: size,
        height: size,
        backgroundColor: color ?? VARIANT_VAR[variant],
        ...style,
      }}
      {...props}
    />
  ),
)
AgentDot.displayName = 'AgentDot'

export { AgentDot }
