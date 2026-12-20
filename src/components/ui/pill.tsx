import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

/**
 * Pill Component — Editorial Luxury Design System (DESIGN.md §10 Pills / badges / status)
 *
 * A rounded status/label chip. Distinct from Badge (which is SHARP, §global radius:0):
 * the Pill opts back into the 100px radius via the `.rounded-pill` carve-out class
 * (the global `* { border-radius: 0 !important }` in design-system/styles/globals.css
 * would otherwise silently ignore any `rounded-*` utility — component-standards Rule 4).
 *
 * Status backgrounds use the /15 alpha; Badge uses /20 per component-standards
 * Rule 2.
 */

const pillVariants = cva(
  cn(
    'inline-flex items-center gap-[5px]',
    'font-medium whitespace-nowrap',
    'transition-colors duration-150',
    // Opt back into the 100px pill radius (beats the global radius:0 reset).
    'rounded-pill',
  ),
  {
    variants: {
      variant: {
        default: 'bg-orion-bg-tertiary text-orion-fg-3',
        gold: 'bg-orion-gold/15 text-orion-gold uppercase font-semibold tracking-wide',
        'status-active': 'bg-orion-success/15 text-orion-success',
        'status-running': 'bg-orion-gold/15 text-orion-gold',
        'status-error': 'bg-orion-error/15 text-orion-error',
      },
      size: {
        xs: 'text-[9px] px-[7px] py-[2px]',
        sm: 'text-[10px] px-2 py-[2px]',
        default: 'text-[11px] px-[10px] py-1',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

export interface PillProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof pillVariants> {}

const Pill = React.forwardRef<HTMLSpanElement, PillProps>(
  ({ className, variant, size, ...props }, ref) => (
    <span
      ref={ref}
      className={cn(pillVariants({ variant, size, className }))}
      {...props}
    />
  ),
)
Pill.displayName = 'Pill'

/**
 * PillDot — optional leading status dot for a Pill (5px, gold, circle).
 * Uses `.rounded-dot` to opt back into the circle radius.
 */
export type PillDotProps = React.HTMLAttributes<HTMLSpanElement>

const PillDot = React.forwardRef<HTMLSpanElement, PillDotProps>(
  ({ className, ...props }, ref) => (
    <span
      ref={ref}
      aria-hidden="true"
      className={cn(
        // .rounded-dot beats the global radius:0 reset (carve-out — see globals.css)
        'inline-block w-[5px] h-[5px] shrink-0 bg-orion-gold rounded-dot',
        className,
      )}
      {...props}
    />
  ),
)
PillDot.displayName = 'PillDot'

export { Pill, PillDot, pillVariants }
