/**
 * useCanvasSelection
 *
 * Manages canvas selection state and provides methods for the
 * UniversalSelectionToolbar to interact with chat.
 */

import { useCallback } from 'react'
import { useCanvasStore } from '@/stores/canvasStore'
import type { SelectionEvent, SelectionRect } from '@/types/canvas-selection'
import { getActionsForSelection } from '@/types/canvas-selection'
import type { ContentBlockParam, ImageBlockParam, Base64ImageSource } from '@/lib/sdk/content-blocks'

interface UseCanvasSelectionReturn {
  selection: SelectionEvent | null
  selectionRect: SelectionRect | null
  actions: ReturnType<typeof getActionsForSelection> | null
  setSelection: (sel: SelectionEvent | null, rect: SelectionRect | null) => void
  clearSelection: () => void
  /** Build the chat message + content blocks for "Send to Chat" */
  buildChatPayload: () => { message: string; contentBlocks?: ContentBlockParam[] } | null
}

export function useCanvasSelection(): UseCanvasSelectionReturn {
  const selection = useCanvasStore((s) => s.selection)
  const selectionRect = useCanvasStore((s) => s.selectionRect)
  const setSelection = useCanvasStore((s) => s.setSelection)
  const clearSelection = useCanvasStore((s) => s.clearSelection)

  const actions = selection ? getActionsForSelection(selection) : null

  const buildChatPayload = useCallback(() => {
    if (!selection) return null

    switch (selection.type) {
      case 'text': {
        const prefix = selection.sourceMode === 'code'
          ? '[Selected Code]\n```\n'
          : selection.sourceMode === 'pdf'
            ? '[Selected from PDF]\n'
            : '[Selected Text]\n'
        const suffix = selection.sourceMode === 'code' ? '\n```' : ''
        return { message: `${prefix}${selection.text}${suffix}` }
      }

      case 'image-region': {
        const blocks: ContentBlockParam[] = []
        if (selection.croppedBase64 && selection.mimeType) {
          blocks.push({
            type: 'image',
            source: {
              type: 'base64',
              media_type: selection.mimeType,
              data: selection.croppedBase64,
            } as Base64ImageSource,
          } as ImageBlockParam)
        }
        return {
          message: '[Selected image region from canvas]',
          contentBlocks: blocks.length > 0 ? blocks : undefined,
        }
      }

      case 'spreadsheet': {
        return {
          message: `[Selected cells: ${selection.rangeLabel}]\n${selection.text}`,
        }
      }

      default:
        return null
    }
  }, [selection])

  return {
    selection,
    selectionRect,
    actions,
    setSelection,
    clearSelection,
    buildChatPayload,
  }
}
