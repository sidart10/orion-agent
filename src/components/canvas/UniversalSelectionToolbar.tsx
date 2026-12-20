/**
 * UniversalSelectionToolbar
 *
 * Floating toolbar that appears near the user's selection in the canvas.
 * Reads selection state from canvasStore and provides contextual actions
 * (Send to Chat, Copy, Edit with AI) based on the selection type.
 */

'use client'

import { useMemo } from 'react'
import { useFloating, offset, flip, shift, autoUpdate } from '@floating-ui/react-dom'
import { MessageSquareShare, Copy, Sparkles, Check } from 'lucide-react'
import { useCanvasSelection } from '@/hooks/useCanvasSelection'
import { usePendingPromptStore } from '@/stores/pendingPromptStore'
import { useCopyState } from '@/hooks/useCopyState'
import { useCanvasStore } from '@/stores/canvasStore'

export function UniversalSelectionToolbar() {
  const { selection, selectionRect, actions, buildChatPayload, clearSelection } =
    useCanvasSelection()
  const { state: copyState, copy } = useCopyState(1500)
  const visualAnnotationActive = useCanvasStore(
    (s) => s.visualAnnotation.status === 'active',
  ) === true

  // Virtual reference element for Floating UI positioning
  const virtualRef = useMemo(() => {
    if (!selectionRect) return null
    return {
      getBoundingClientRect: () => ({
        x: selectionRect.x,
        y: selectionRect.y,
        width: selectionRect.width,
        height: selectionRect.height,
        top: selectionRect.y,
        left: selectionRect.x,
        right: selectionRect.x + selectionRect.width,
        bottom: selectionRect.y + selectionRect.height,
      }),
    }
  }, [selectionRect])

  const { refs, floatingStyles } = useFloating({
    placement: 'top',
    middleware: [offset(8), flip(), shift({ padding: 8 })],
    whileElementsMounted: autoUpdate,
    elements: {
      reference: virtualRef,
    },
  })

  // Don't render if nothing is selected
  if (visualAnnotationActive || !selection || !selectionRect || !actions) return null

  // Extract copyable text from selection
  const getCopyableText = (): string => {
    switch (selection.type) {
      case 'text':
        return selection.text
      case 'spreadsheet':
        return selection.text
      case 'image-region':
        return '' // Images can't be copied as text
      default:
        return ''
    }
  }

  const handleSendToChat = () => {
    const payload = buildChatPayload()
    if (!payload) return

    usePendingPromptStore.getState().setPending({
      message: payload.message,
      contentBlocks: payload.contentBlocks,
    })
    clearSelection()
  }

  const handleEditWithAI = () => {
    const payload = buildChatPayload()
    if (!payload) return

    usePendingPromptStore.getState().setPending({
      message: 'Edit this part of the image: ',
      contentBlocks: payload.contentBlocks,
    })
    clearSelection()
  }

  const handleCopy = async () => {
    const text = getCopyableText()
    if (text) {
      await copy(text)
    }
  }

  const copyableText = getCopyableText()

  return (
    <div
      ref={refs.setFloating}
      style={floatingStyles}
      role="toolbar"
      aria-label="Selection actions"
      data-testid="universal-selection-toolbar"
      className="z-50 flex items-center gap-0.5 border border-orion-border bg-orion-bg px-1 py-0.5 shadow-lg animate-in fade-in-0 zoom-in-95 duration-150"
    >
      {/* Send to Chat */}
      {actions.sendToChat && (
        <button
          type="button"
          onClick={handleSendToChat}
          className="flex items-center gap-1.5 px-2 py-1.5 text-xs font-medium text-orion-gold hover:bg-orion-gold/10 transition-colors"
          aria-label="Send to Chat"
          data-testid="selection-send-to-chat"
        >
          <MessageSquareShare className="h-3.5 w-3.5" />
          <span>Send to Chat</span>
        </button>
      )}

      {/* Edit with AI (image-region only) */}
      {actions.editWithAI && (
        <button
          type="button"
          onClick={handleEditWithAI}
          className="flex items-center gap-1.5 px-2 py-1.5 text-xs font-medium text-orion-fg-muted hover:text-orion-fg hover:bg-white/5 transition-colors"
          aria-label="Edit with AI"
          data-testid="selection-edit-with-ai"
        >
          <Sparkles className="h-3.5 w-3.5" />
          <span>Edit</span>
        </button>
      )}

      {/* Copy (only when there's text to copy) */}
      {actions.copy && copyableText && (
        <button
          type="button"
          onClick={handleCopy}
          className="flex items-center gap-1.5 px-2 py-1.5 text-xs font-medium text-orion-fg-muted hover:text-orion-fg hover:bg-white/5 transition-colors"
          aria-label={copyState === 'copied' ? 'Copied' : 'Copy'}
          data-testid="selection-copy"
        >
          {copyState === 'copied' ? (
            <Check className="h-3.5 w-3.5 text-green-400" />
          ) : (
            <Copy className="h-3.5 w-3.5" />
          )}
          <span>{copyState === 'copied' ? 'Copied' : 'Copy'}</span>
        </button>
      )}
    </div>
  )
}
