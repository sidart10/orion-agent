import * as React from 'react'
import { cn } from '@/lib/utils'

/**
 * SectionLabel — Editorial Luxury Design System (CANONICAL §12 Section Divider +
 * component-standards Rule 6 Section Header).
 *
 * Renders a small uppercase caps label followed by a hairline gradient line that
 * fades from the border color to transparent. Used to delimit content sections.
 *
 * 0 raw colors — label uses the fg-4 alias (faint), line uses orion-border.
 */

export interface SectionLabelProps
  extends React.HTMLAttributes<HTMLDivElement> {
  /** The label text (rendered uppercase via tracking + caps). */
  children: React.ReactNode
  /**
   * Render the trailing gradient line (CANONICAL §12 .section-line).
   * @default true
   */
  showLine?: boolean
}

const SectionLabel = React.forwardRef<HTMLDivElement, SectionLabelProps>(
  ({ className, children, showLine = true, ...props }, ref) => (
    <div
      ref={ref}
      className={cn('flex items-center gap-3.5', className)}
      {...props}
    >
      <span className="text-[10px] uppercase tracking-[0.12em] font-semibold text-orion-fg-4 shrink-0">
        {children}
      </span>
      {showLine && (
        <span
          aria-hidden="true"
          className="flex-1 h-px bg-gradient-to-r from-orion-border to-transparent"
        />
      )}
    </div>
  ),
)
SectionLabel.displayName = 'SectionLabel'

export { SectionLabel }
