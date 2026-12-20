/**
 * TiptapSelectionBridge
 *
 * Renderless component that bridges Tiptap editor text selections to the
 * canvas selection store, enabling the Universal Selection Toolbar.
 *
 * Listens to Tiptap's `selectionUpdate` event and, when text is selected,
 * computes the bounding rect relative to a container element and writes
 * a TextSelection to the canvas store. Debounces updates by 200ms to
 * avoid rapid fire during drag-select.
 */

'use client'

import { useEffect, useRef } from 'react'
import type { Editor } from '@tiptap/react'
import { useCanvasStore } from '@/stores/canvasStore'
import type { TextSelection, SelectionRect } from '@/types/canvas-selection'

interface TiptapSelectionBridgeProps {
  editor: Editor | null
  containerRef: React.RefObject<HTMLElement | null>
}

export function TiptapSelectionBridge({ editor, containerRef }: TiptapSelectionBridgeProps) {
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (!editor || editor.isDestroyed) return

    const handleSelectionUpdate = () => {
      if (debounceRef.current) clearTimeout(debounceRef.current)

      debounceRef.current = setTimeout(() => {
        const { from, to, empty } = editor.state.selection

        if (empty || from === to) {
          useCanvasStore.getState().clearSelection()
          return
        }

        const selectedText = editor.state.doc.textBetween(from, to, '\n')
        if (!selectedText.trim()) {
          useCanvasStore.getState().clearSelection()
          return
        }

        const selection: TextSelection = {
          type: 'text',
          text: selectedText,
          sourceMode: 'document',
        }

        // Compute bounding rect from DOM selection relative to container
        const domSelection = window.getSelection()
        if (domSelection && domSelection.rangeCount > 0) {
          const range = domSelection.getRangeAt(0)
          const rangeRect = range.getBoundingClientRect()
          const containerRect = containerRef.current?.getBoundingClientRect()

          if (containerRect && rangeRect.width > 0) {
            const rect: SelectionRect = {
              x: rangeRect.x - containerRect.x,
              y: rangeRect.y - containerRect.y,
              width: rangeRect.width,
              height: rangeRect.height,
            }
            useCanvasStore.getState().setSelection(selection, rect)
          }
        }
      }, 200)
    }

    editor.on('selectionUpdate', handleSelectionUpdate)

    return () => {
      editor.off('selectionUpdate', handleSelectionUpdate)
      if (debounceRef.current) clearTimeout(debounceRef.current)
    }
  }, [editor, containerRef])

  return null
}
