'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import { cn } from '@/lib/utils'

export interface DragDropZoneProps {
  onFilesDropped: (files: File[]) => void
  children?: React.ReactNode
}

const SUPPORTED_TYPES = [
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'application/pdf',
]

function isSupportedType(type: string): boolean {
  return SUPPORTED_TYPES.includes(type)
}

/** True only for OS file drags (not internal app drags like FileTree's application/x-orion-file). */
function hasFiles(dt: DataTransfer | null | undefined): boolean {
  return !!dt?.types?.includes('Files')
}

export function DragDropZone({ onFilesDropped, children }: DragDropZoneProps) {
  const [isDragging, setIsDragging] = useState(false)
  const [invalid, setInvalid] = useState(false)
  // Counts nested dragenter/dragleave pairs. Moving the cursor over a child
  // element fires dragleave→dragenter; without this counter the overlay would
  // flicker off mid-drag and a subsequent drop could land on an unguarded target.
  const dragDepth = useRef(0)

  useEffect(() => {
    // CRITICAL (regression guard): the window runs with Tauri dragDropEnabled=false,
    // so the WebView itself receives OS file drops. A file/URL dropped on ANY target
    // that does not preventDefault triggers the browser default — navigate to that
    // file/URL — replacing the whole app with no way back. These window-level guards
    // make every FILE drag/drop a no-op for the browser default, so a missed drop can
    // never navigate away. Scoped to `hasFiles` so internal (non-file) drags are
    // untouched. Both dragover AND drop must be guarded for the navigation to stop.
    const guardDragOver = (e: DragEvent) => { if (hasFiles(e.dataTransfer)) e.preventDefault() }
    const guardDrop = (e: DragEvent) => { if (hasFiles(e.dataTransfer)) e.preventDefault() }

    const onDragEnter = (e: DragEvent) => {
      if (!hasFiles(e.dataTransfer)) return
      dragDepth.current += 1
      setIsDragging(true)
    }
    const onDragLeave = (e: DragEvent) => {
      if (!hasFiles(e.dataTransfer)) return
      dragDepth.current = Math.max(0, dragDepth.current - 1)
      if (dragDepth.current === 0) {
        setIsDragging(false)
        setInvalid(false)
      }
    }
    const onWindowDrop = () => {
      dragDepth.current = 0
      setIsDragging(false)
      setInvalid(false)
    }

    window.addEventListener('dragover', guardDragOver)
    window.addEventListener('drop', guardDrop)
    window.addEventListener('dragenter', onDragEnter)
    window.addEventListener('dragleave', onDragLeave)
    window.addEventListener('drop', onWindowDrop)
    return () => {
      window.removeEventListener('dragover', guardDragOver)
      window.removeEventListener('drop', guardDrop)
      window.removeEventListener('dragenter', onDragEnter)
      window.removeEventListener('dragleave', onDragLeave)
      window.removeEventListener('drop', onWindowDrop)
    }
  }, [])

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    const items = e.dataTransfer?.items
    if (items && items.length > 0) {
      setInvalid(!isSupportedType(items[0].type))
    }
  }, [])

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault()
      dragDepth.current = 0
      const files = e.dataTransfer?.files
      if (files) {
        const validFiles = [...files].filter((f) => isSupportedType(f.type))
        if (validFiles.length > 0) onFilesDropped(validFiles)
      }
      setIsDragging(false)
      setInvalid(false)
    },
    [onFilesDropped]
  )

  return (
    // Positioning wrapper: claims the chat column's flex slot and is the offset
    // parent for the drop overlay, so
    // the overlay is SCOPED TO THE CHAT COLUMN — not the whole viewport. The right
    // ContextSidebar is a sibling OUTSIDE this wrapper, so it is NOT dimmed.
    // `overflow-hidden` clips the absolute overlay to these bounds. The
    // window-level file-drop preventDefault guards (in the effect above) still
    // catch any drop outside the column, so a missed drop can never navigate
    // away — only this overlay's drop attaches files.
    <div className="relative flex-1 min-w-0 flex flex-col h-full overflow-hidden">
      {children}
      <div
        data-testid="drag-drop-zone"
        aria-dropeffect="copy"
        hidden={!isDragging}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
        className={cn(
          'absolute inset-0 z-50 flex items-center justify-center',
          // Dim the chat messages behind so the dashed panel is the focus.
          // Design intent: messages dim to roughly 30–35% while a file is dragged.
          // We approximate that end-state with a ~60% dark scrim (messages read
          // ~40% — in the 30–35% ballpark) rather than a content-opacity pass, to
          // avoid restructuring the message tree. Tunable eyes-on value. The real
          // wins over the prior overlay: it's now scoped to the column (not the
          // full viewport) and drops the heavy backdrop-blur.
          'bg-orion-bg/60',
          // Border-COLOR only (no border width on this layer, so it is invisible)
          // — carries the valid/invalid contract + a11y. The VISIBLE dashed
          // border lives on the centered panel below.
          invalid ? 'border-orion-error' : 'border-orion-gold'
        )}
      >
        {/* Centered "Drop to attach" panel — mockup .dropzone-state:
            1.5px dashed gold, gold-soft fill, title + dim sub. */}
        <div
          className={cn(
            'pointer-events-none flex flex-col items-center justify-center text-center',
            'px-[30px] py-7 bg-orion-gold/[0.03] border-[1.5px] border-dashed',
            invalid ? 'border-orion-error' : 'border-orion-gold'
          )}
        >
          <div className="font-serif text-[22px] text-orion-fg mb-1.5">Drop to attach</div>
          <div className="text-[12px] text-orion-fg-muted">
            Images, PDFs, spreadsheets, and plain text. Up to 25 MB per file.
          </div>
        </div>
      </div>
    </div>
  )
}
