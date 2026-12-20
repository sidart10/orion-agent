/**
 * CanvasSwitcher — `Canvas N` pill strip (exported but not mounted anywhere;
 * ChatHeader does not render it either).
 *
 * One pill per numbered canvas + a tooltipped "+" (New canvas). The active pill
 * is gold (dark text per the gold-button contrast rule); inactive pills are
 * muted ghosts. SHARP corners — the global border-radius:0 rule applies. The
 * active highlight travels between pills via a shared-layout `motion` element,
 * gated by useReducedMotion + DURATION.canvas + EASE.luxury.
 */

'use client'

import { Plus, X } from 'lucide-react'
import { cn } from '@/lib/utils'
import { motion, useReducedMotion, DURATION, EASE } from '@/lib/motion'
import { useCanvasStore } from '@/stores/canvasStore'

export function CanvasSwitcher({ className }: { className?: string }) {
  const reduce = useReducedMotion()
  const canvases = useCanvasStore((s) => s.canvases)
  const activeCanvasId = useCanvasStore((s) => s.activeCanvasId)
  const switchCanvas = useCanvasStore((s) => s.switchCanvas)
  const createCanvas = useCanvasStore((s) => s.createCanvas)
  const removeCanvas = useCanvasStore((s) => s.removeCanvas)

  // Optional-chained: partial store mocks in tests may omit `canvases`.
  const list = canvases ?? []
  if (list.length === 0) return null

  // Stable ordering by ordinal so pills don't reshuffle on switch.
  const ordered = [...list].sort((a, b) => a.ordinal - b.ordinal)
  // Never offer to close the LAST canvas — there must always be one.
  const canRemove = list.length > 1

  return (
    <div
      className={cn('flex items-center gap-1', className)}
      role="tablist"
      aria-label="Canvases"
      data-testid="canvas-pills"
    >
      {ordered.map((c) => {
        const isActive = c.id === activeCanvasId
        return (
          <div
            key={c.id}
            className="group relative flex items-center"
            data-testid={`canvas-pill-wrap-${c.ordinal}`}
          >
            <button
              type="button"
              role="tab"
              aria-selected={isActive}
              onClick={() => switchCanvas(c.id)}
              data-testid={`canvas-pill-${c.ordinal}`}
              title={isActive ? undefined : `Switch to Canvas ${c.ordinal}`}
              className={cn(
                'relative py-1 text-xs font-medium whitespace-nowrap transition-colors',
                // Extra right padding when the × is shown so the label and the
                // close control never overlap.
                canRemove ? 'pl-3 pr-6' : 'px-3',
                'focus:outline-hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-orion-gold focus-visible:outline-offset-2',
                isActive
                  ? 'text-[#1A1A1A]'
                  : 'text-orion-fg-muted hover:text-orion-fg',
              )}
            >
              {isActive && (
                <motion.span
                  layoutId={reduce ? undefined : 'canvas-pill-active'}
                  className="absolute inset-0 bg-orion-gold -z-10"
                  transition={
                    reduce
                      ? { duration: 0 }
                      : { duration: DURATION.canvas, ease: EASE.luxury }
                  }
                />
              )}
              <span className="relative">Canvas {c.ordinal}</span>
            </button>

            {/* Close (×) — a MUTED control (never gold; the active pill keeps
                the one gold action). Hidden unless this is the active pill or
                the row is hovered/focused. Suppressed entirely for the last
                canvas (there must always be one). */}
            {canRemove && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  removeCanvas(c.id)
                }}
                aria-label={`Close Canvas ${c.ordinal}`}
                data-testid={`canvas-pill-close-${c.ordinal}`}
                className={cn(
                  'absolute right-1 top-1/2 -translate-y-1/2 flex items-center justify-center p-0.5',
                  'transition-opacity opacity-0 focus:opacity-100 group-hover:opacity-100',
                  isActive && 'opacity-100',
                  // Muted control: on the gold active pill the × reads as dark;
                  // otherwise muted → error on hover.
                  isActive
                    ? 'text-[#1A1A1A]/70 hover:text-orion-error'
                    : 'text-orion-fg-muted hover:text-orion-error',
                  'focus:outline-hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-orion-gold focus-visible:outline-offset-1',
                )}
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>
        )
      })}

      {/* New-canvas pill — createCanvas already makes the new canvas active.
          Tooltipped so the "+" is never a mystery control (ISS-20260612-003). */}
      <button
        type="button"
        onClick={() => {
          createCanvas()
        }}
        aria-label="New canvas"
        title="New canvas"
        data-testid="canvas-pill-add"
        className={cn(
          'px-2 py-1 flex items-center justify-center',
          'text-orion-fg-muted hover:text-orion-gold transition-colors',
          'focus:outline-hidden focus-visible:outline focus-visible:outline-2 focus-visible:outline-orion-gold focus-visible:outline-offset-2',
        )}
      >
        <Plus className="w-4 h-4" />
      </button>
    </div>
  )
}
