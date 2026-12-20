import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'

/**
 * Text — Editorial Luxury Design System (orion.design.md Components:
 * text-secondary, text-tertiary, text-faint).
 *
 * A polymorphic text primitive whose variant maps to the reconciled fg scale:
 *   secondary -> fg-2 (fg-muted)   tertiary -> fg-3 (fg-subtle)   faint -> fg-4 (fg-faint)
 *
 * Renders a <span> by default; pass `as` to render p/div/etc. 0 raw colors.
 */

const textVariants = cva('', {
  variants: {
    variant: {
      /** orion.design.md text-secondary — fg-2 (secondary body). */
      secondary: 'text-orion-fg-muted text-sm',
      /** orion.design.md text-tertiary — fg-3 (caption). */
      tertiary: 'text-orion-fg-subtle text-xs',
      /** orion.design.md text-faint — fg-4 (caption-sm). */
      faint: 'text-orion-fg-faint text-xs',
    },
  },
  defaultVariants: {
    variant: 'secondary',
  },
})

type TextElement = 'span' | 'p' | 'div' | 'label'

export interface TextProps
  extends React.HTMLAttributes<HTMLElement>,
    VariantProps<typeof textVariants> {
  /** Element to render. @default 'span' */
  as?: TextElement
}

const Text = React.forwardRef<HTMLElement, TextProps>(
  ({ className, variant, as = 'span', ...props }, ref) => {
    const Comp = as as React.ElementType
    return (
      <Comp
        ref={ref}
        className={cn(textVariants({ variant, className }))}
        {...props}
      />
    )
  },
)
Text.displayName = 'Text'

export { Text, textVariants }
