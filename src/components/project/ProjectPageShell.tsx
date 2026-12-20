/**
 * ProjectPageShell — the shared width/scale wrapper every project surface mounts in.
 *
 * Owns (build-spec synth.widthModelRecommendation):
 *  - the `.project-page-root` editorial scale scope (13px base + tabular figures),
 *  - the two width behaviors keyed off surface type:
 *      reading (Home/Sessions/Files/Settings) → 1180px capped, centered, 40/48/96 padding
 *      board   (Tasks) → fluid/uncapped, 40/48/24 padding (the kanban owns its own
 *                        min-width:1260 + horizontal scroll inside .kanban-wrap)
 *
 * One edit changes width app-wide. The cap is the literal mockup 1180 (1280 fallback
 * is a one-line change if the gutters read too large on very wide monitors).
 *
 * TASK-001 subtask 6 — rebuilt to mockup (replaces the disposable inline 1240 shell).
 */

import type { ReactNode } from 'react'
import { cn } from '@/lib/utils'

export interface ProjectPageShellProps {
  variant?: 'reading' | 'board'
  children: ReactNode
  className?: string
}

export function ProjectPageShell({ variant = 'reading', children, className }: ProjectPageShellProps) {
  return (
    <div
      data-testid="project-page-shell"
      data-variant={variant}
      // One shared page width across ALL project surfaces (Home/Tasks/Sessions/
      // Settings) — centered 1320 column. The board no longer full-bleeds; it fits
      // 5 columns inside this width, so Tasks and Home read as the same page.
      // maxWidth is inline (JIT-safe) so HMR reflects it without a .next reset.
      style={{ maxWidth: 1320 }}
      className={cn(
        'project-page-root mx-auto px-12 pt-10',
        variant === 'reading' ? 'pb-24' : 'pb-6',
        className,
      )}
    >
      {children}
    </div>
  )
}
