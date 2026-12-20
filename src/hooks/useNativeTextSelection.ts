/**
 * useNativeTextSelection
 *
 * Detects native browser text selection within a container element.
 * Emits SelectionEvent when text is selected, clears when deselected.
 * Works for any read-only content (code, PDF, fallback text).
 */

import { useEffect, useRef, useCallback } from 'react'
import { useCanvasStore } from '@/stores/canvasStore'
import type { TextSelection, SelectionRect } from '@/types/canvas-selection'

interface UseNativeTextSelectionOptions {
  containerRef: React.RefObject<HTMLElement | null>
  sourceMode: 'code' | 'pdf'
  enabled?: boolean
}

export function useNativeTextSelection({ containerRef, sourceMode, enabled = true }: UseNativeTextSelectionOptions) {
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const handleSelectionChange = useCallback(() => {
    if (!enabled) return
    if (debounceRef.current) clearTimeout(debounceRef.current)

    debounceRef.current = setTimeout(() => {
      const selection = window.getSelection()
      if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
        useCanvasStore.getState().clearSelection()
        return
      }

      const container = containerRef.current
      if (!container) return

      // Verify selection is within our container
      const range = selection.getRangeAt(0)
      if (!container.contains(range.commonAncestorContainer)) {
        return
      }

      const text = selection.toString().trim()
      if (!text) {
        useCanvasStore.getState().clearSelection()
        return
      }

      const rangeRect = range.getBoundingClientRect()
      const containerRect = container.getBoundingClientRect()

      const sel: TextSelection = {
        type: 'text',
        text,
        sourceMode,
      }

      const rect: SelectionRect = {
        x: rangeRect.x - containerRect.x,
        y: rangeRect.y - containerRect.y,
        width: rangeRect.width,
        height: rangeRect.height,
      }

      useCanvasStore.getState().setSelection(sel, rect)
    }, 200)
  }, [containerRef, sourceMode, enabled])

  useEffect(() => {
    document.addEventListener('selectionchange', handleSelectionChange)
    return () => {
      document.removeEventListener('selectionchange', handleSelectionChange)
      if (debounceRef.current) clearTimeout(debounceRef.current)
    }
  }, [handleSelectionChange])
}
