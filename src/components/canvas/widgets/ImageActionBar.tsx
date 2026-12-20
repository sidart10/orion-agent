/**
 * ImageActionBar — shared toolbar for image actions.
 *
 * Used by OrionImage (single images), OrionImageGrid (gallery thumbnails),
 * and ImagePreviewContext (lightbox overlay). Provides Send to Chat,
 * Edit with AI, Annotate, and Expand actions.
 */

'use client'

import React, { useCallback } from 'react'
import { MessageSquareShare, Sparkles, SquareDashedMousePointer, Expand } from 'lucide-react'
import { usePendingPromptStore } from '@/stores/pendingPromptStore'
import { useCanvasStore } from '@/stores/canvasStore'
import { cn } from '@/lib/utils'

export interface ImageActionBarProps {
  /** Original file path (for base64 reading) */
  src: string
  /** Open lightbox — omit in lightbox context (already expanded) */
  onExpand?: () => void
  /** Enter visual annotation mode — omit where the image is not the active widget surface. */
  onAnnotate?: () => void
  /** @deprecated T4 visual annotation replaces marquee region selection. */
  onSelectRegion?: () => void
  /** Enter marquee mode for editing — when provided, Edit button calls this instead of direct pre-fill */
  onEditWithAI?: () => void
  /** Extra CSS classes for the container */
  className?: string
  /** When true, always visible (for lightbox). When false, shown via group-hover. */
  persistent?: boolean
}

export function ImageActionBar({
  src,
  onExpand,
  onAnnotate,
  onSelectRegion,
  onEditWithAI,
  className,
  persistent = false,
}: ImageActionBarProps) {
  const visualAnnotationActive = useCanvasStore(
    (s) => s.visualAnnotation.status === 'active',
  ) === true

  const handleSendToChat = useCallback((e: React.MouseEvent) => {
    e.stopPropagation()
    // Text-only prompt with file path — avoids AsyncIterable SDK hang.
    // The model can read/view the image via its tools if needed.
    usePendingPromptStore.getState().setPending({
      message: `Here is an image from the canvas: "${src}". `,
    })
  }, [src])

  const handleEditWithAI = useCallback((e: React.MouseEvent) => {
    e.stopPropagation()
    // When onEditWithAI is provided, delegate to it (enters marquee mode)
    if (onEditWithAI) {
      onEditWithAI()
      return
    }
    // Fallback: text-only pre-fill for contexts without marquee support.
    // Avoids AsyncIterable SDK hang — edit_image reads from disk.
    usePendingPromptStore.getState().setPending({
      message: `Use the edit_image tool on "${src}" to edit this image. Here is what I want changed: `,
    })
  }, [src, onEditWithAI])

  const handleAnnotate = useCallback((e: React.MouseEvent) => {
    e.stopPropagation()
    const annotate = onAnnotate ?? onSelectRegion
    annotate?.()
  }, [onAnnotate, onSelectRegion])

  const handleExpand = useCallback((e: React.MouseEvent) => {
    e.stopPropagation()
    onExpand?.()
  }, [onExpand])

  const btnBase = 'flex items-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium transition-colors disabled:opacity-50'

  if (visualAnnotationActive) return null

  return (
    <div
      className={cn(
        'flex items-center gap-0.5 rounded-lg border border-orion-border bg-orion-bg/95 px-1 py-0.5 shadow-lg backdrop-blur-sm',
        !persistent && 'opacity-0 group-hover:opacity-100 pointer-events-none group-hover:pointer-events-auto transition-opacity duration-150',
        className,
      )}
      data-testid="image-action-bar"
    >
      {/* Send to Chat */}
      <button
        type="button"
        onClick={handleSendToChat}

        className={cn(btnBase, 'text-orion-gold hover:bg-orion-gold/10')}
        title="Send to Chat"
        aria-label="Send image to chat"
        data-testid="image-send-to-chat"
      >
        <MessageSquareShare className="h-3.5 w-3.5" />
        <span>Chat</span>
      </button>

      <div className="w-px h-4 bg-orion-border" />

      {/* Edit with AI */}
      <button
        type="button"
        onClick={handleEditWithAI}

        className={cn(btnBase, 'text-orion-fg-muted hover:text-orion-fg hover:bg-white/5')}
        title="Edit with AI"
        aria-label="Edit image with AI"
        data-testid="image-edit-with-ai"
      >
        <Sparkles className="h-3.5 w-3.5" />
        <span>Edit</span>
      </button>

      {/* Annotate (optional — single active image widgets only) */}
      {(onAnnotate || onSelectRegion) && (
        <>
          <div className="w-px h-4 bg-orion-border" />
          <button
            type="button"
            onClick={handleAnnotate}
            className={cn(btnBase, 'text-orion-fg-muted hover:text-orion-fg hover:bg-white/5')}
            title="Annotate image"
            aria-label="Annotate image"
            data-testid="image-annotate"
          >
            <SquareDashedMousePointer className="h-3.5 w-3.5" />
          </button>
        </>
      )}

      {/* Expand / Lightbox (optional — omitted when already in lightbox) */}
      {onExpand && (
        <>
          <div className="w-px h-4 bg-orion-border" />
          <button
            type="button"
            onClick={handleExpand}
            className={cn(btnBase, 'text-orion-fg-muted hover:text-orion-fg hover:bg-white/5')}
            title="Expand (fullscreen preview)"
            aria-label="Expand image"
            data-testid="image-expand"
          >
            <Expand className="h-3.5 w-3.5" />
          </button>
        </>
      )}
    </div>
  )
}
