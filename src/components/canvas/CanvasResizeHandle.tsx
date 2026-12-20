/**
 * CanvasResizeHandle Component
 * Resizable Canvas Plan: Drag handle between chat and canvas panels
 *
 * A thin vertical handle that appears between the chat and canvas panels
 * at desktop breakpoint (>=1280px) when the canvas is open in resizable mode.
 */

'use client'

import { Separator } from 'react-resizable-panels'

export function CanvasResizeHandle() {
  return (
    <Separator
      className="group w-1.5 bg-transparent hover:bg-orion-gold/20 active:bg-orion-gold/30 transition-colors cursor-col-resize flex items-center justify-center"
      data-testid="canvas-resize-handle"
    >
      <div className="w-0.5 h-8 rounded-full bg-orion-border group-hover:bg-orion-gold/60 transition-colors" />
    </Separator>
  )
}
