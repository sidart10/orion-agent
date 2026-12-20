/**
 * PaletteContainer Component
 * Phase 2: Slash Command Palette V4 — Two-Column Layout
 *
 * Outer shell for the hierarchical palette.
 * In browse mode: renders left + right columns side by side.
 * In filter mode: renders flat filter list at full width.
 * Footer always at bottom.
 */

import type { CSSProperties } from 'react'

interface PaletteContainerProps {
  mode: 'browse' | 'filter'
  className?: string
  style?: CSSProperties
  children: React.ReactNode
  footer?: React.ReactNode
  /** Expand to wider layout (e.g., three-column plugin drill-down) */
  wide?: boolean
  /**
   * Collision-aware height ceiling (px). The palette is anchored above the
   * composer; on surfaces where the composer sits high (launchpad centered
   * hero inside a scroll container) the default 460px ceiling overflows the
   * clipping ancestor and the top rows get cut off (ISS-20260612-002). The
   * anchor measures its real headroom and passes it here.
   */
  maxHeight?: number
}

export function PaletteContainer({ mode, className, style, children, footer, wide, maxHeight }: PaletteContainerProps) {
  return (
    <div
      role="listbox"
      aria-label="Available commands"
      data-testid="palette-container"
      data-mode={mode}
      className={`${wide ? 'max-w-[660px]' : 'max-w-[480px]'} w-full flex flex-col max-h-[460px] overflow-hidden rounded-card bg-orion-surface border border-orion-border-strong backdrop-blur-[20px] ${className ?? ''}`}
      style={{
        ...style,
        boxShadow: '0 -24px 80px -12px rgba(0,0,0,0.6)',
        WebkitBackdropFilter: 'blur(20px)',
        // Inline style wins over the max-h-[460px] class; clamp to the class
        // ceiling so a generous headroom never EXPANDS past the design height.
        ...(maxHeight !== undefined
          ? { maxHeight: Math.min(maxHeight, 460) }
          : {}),
      }}
    >
      <div
        data-testid="palette-content-area"
        className={`flex-1 overflow-hidden ${mode === 'browse' ? 'flex flex-row' : 'flex flex-col'}`}
      >
        {children}
      </div>
      {footer}
    </div>
  )
}
