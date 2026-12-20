/**
 * QueuedMessageBubble Component
 * Phase 4: Inline Ghost Bubbles UI (Option B)
 *
 * Renders a dimmed/ghost version of a UserMessage for queued messages.
 * Shows inline in the message stream with:
 * - Dashed border instead of solid background
 * - 40-50% opacity to indicate queued (not yet sent) state
 * - Queue position label
 * - Remove button visible on hover
 * - Amber styling in error state
 */

import { cn } from '@/lib/utils'
import type { QueuedMessage } from '@/machines/streaming/types/message'
import {
  parseVisualAnnotationContent,
  VisualAnnotationPreview,
} from './VisualAnnotationPreview'

export interface QueuedMessageBubbleProps {
  message: QueuedMessage
  position: number  // 1-based queue position
  onRemove: (id: string) => void
  isErrorState?: boolean
}

export function QueuedMessageBubble({ message, position, onRemove, isErrorState = false }: QueuedMessageBubbleProps) {
  const visualAnnotation = parseVisualAnnotationContent(message.content)
  const removeLabelText = visualAnnotation?.copyText ?? message.content

  return (
    <article data-testid={`queued-message-${message.id}`} className="flex justify-end">
      <div className={cn(
        'group relative rounded-card px-4 py-2 max-w-[85%] border-2 border-dashed',
        isErrorState
          ? 'border-orion-warning/50 opacity-60'
          : 'border-orion-fg-muted/30 opacity-50'
      )}>
        {visualAnnotation ? (
          <VisualAnnotationPreview
            annotation={visualAnnotation}
            contentBlocks={message.contentBlocks}
            className="border-orion-fg-muted/25 bg-orion-bg-secondary"
          />
        ) : (
          <>
            <p className={cn(
              'text-orion-md leading-normal m-0',
              isErrorState ? 'text-orion-warning' : 'text-orion-fg-muted'
            )}>
              {message.content}
            </p>
            {/* Attachment indicator */}
            {message.contentBlocks && message.contentBlocks.length > 0 && (
              <span className="text-xs text-orion-fg-muted mt-1 block">
                {message.contentBlocks.length} attachment{message.contentBlocks.length > 1 ? 's' : ''}
              </span>
            )}
          </>
        )}
        {/* Queue position + status */}
        <div className="flex items-center justify-between mt-1">
          <span className={cn(
            'text-xs',
            isErrorState ? 'text-orion-warning' : 'text-orion-fg-muted'
          )}>
            {isErrorState ? 'Will send on retry' : `#${position} in queue`}
          </span>
          {/* Remove button - visible on hover */}
          <button
            data-testid={`queued-remove-${message.id}`}
            onClick={() => onRemove(message.id)}
            className="opacity-0 group-hover:opacity-100 transition-opacity text-xs text-orion-error hover:text-orion-error ml-2"
            aria-label={`Remove queued message: ${removeLabelText.slice(0, 30)}`}
          >
            Remove
          </button>
        </div>
      </div>
    </article>
  )
}
