/**
 * Canvas Drop Zone Hook
 * Story 3.6: Drag-and-Drop File Opening
 *
 * Manages HTML5 drag-and-drop events on a ref'd element, accepting
 * `application/x-orion-file` payloads and opening files in the canvas.
 */

import { useRef, useState, useEffect } from 'react'
import { useCanvasStore } from '@/stores/canvasStore'
import { getCanvasModeOrFallback, getExtension } from '@/lib/canvas/file-router'

const ORION_FILE_MIME = 'application/x-orion-file'

export function useCanvasDropZone() {
  const [isDragOver, setIsDragOver] = useState(false)
  const dropRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = dropRef.current
    if (!el) return

    const handleDragOver = (e: DragEvent) => {
      e.preventDefault()
    }

    const handleDragEnter = (e: DragEvent) => {
      const types = e.dataTransfer?.types ?? []
      if (types.includes(ORION_FILE_MIME)) {
        setIsDragOver(true)
      }
    }

    const handleDragLeave = () => {
      setIsDragOver(false)
    }

    const handleDrop = (e: DragEvent) => {
      e.preventDefault()
      setIsDragOver(false)

      const raw = e.dataTransfer?.getData(ORION_FILE_MIME)
      if (!raw) return

      try {
        const payload = JSON.parse(raw) as { path: string; name: string; isDirectory: boolean }
        const ext = getExtension(payload.name)
        const mode = getCanvasModeOrFallback(ext)
        if (!mode) return // Binary format — can't preview in canvas
        useCanvasStore.getState().openFile(payload.path, mode)
      } catch {
        // Ignore malformed payloads
      }
    }

    el.addEventListener('dragover', handleDragOver as EventListener)
    el.addEventListener('dragenter', handleDragEnter as EventListener)
    el.addEventListener('dragleave', handleDragLeave)
    el.addEventListener('drop', handleDrop as EventListener)

    return () => {
      el.removeEventListener('dragover', handleDragOver as EventListener)
      el.removeEventListener('dragenter', handleDragEnter as EventListener)
      el.removeEventListener('dragleave', handleDragLeave)
      el.removeEventListener('drop', handleDrop as EventListener)
    }
  }, [])

  return { dropRef, isDragOver }
}
