/**
 * UserMessage Component
 * Phase 2: Message Rendering
 *
 * User message bubble - dark background, right-aligned.
 */

import { cn } from '@/lib/utils'
import type { ContentBlockParam } from '@/lib/sdk/content-blocks'
import { CopyButton } from './CopyButton'
import { MessageActionsMenu } from './MessageActionsMenu'
import { LazyMessageAttachments } from './LazyMessageAttachments'
import {
  parseVisualAnnotationContent,
  VisualAnnotationPreview,
} from './VisualAnnotationPreview'

export interface UserMessageProps {
  /** Message content to display */
  content: string
  /** Content blocks (images, PDFs) attached to this message */
  contentBlocks?: ContentBlockParam[]
  /** CSS class overrides */
  className?: string
}

/**
 * UserMessage - Right-aligned user message bubble
 *
 * Design specs:
 * - Dark brown background (#3D3831)
 * - White text
 * - Right aligned (flex justify-end)
 * - Max width 85%
 * - Padding px-5 py-3.5
 * - Font 14px with relaxed line height
 */
export function UserMessage({ content, contentBlocks, className }: UserMessageProps) {
  const hasAttachments = contentBlocks && contentBlocks.length > 0
  const visualAnnotation = parseVisualAnnotationContent(content)

  // Strip <widget-data> tags — agent needs them, user doesn't
  const displayContent = visualAnnotation
    ? visualAnnotation.copyText
    : content
      .replace(/<widget-data[^>]*>[\s\S]*?<\/widget-data>/g, '')
      .replace(/<widget-data[^>]*>/g, '')  // orphaned opening tags
      .trim()

  // The caption bubble. It fills the right-aligned column the wrapper establishes
  // (the column carries the 85% cap), so `widthClass` is `max-w-full`.
  const bubble = (widthClass: string) => (
    <div
      data-testid="user-message-bubble"
      className={cn(
        // Neutral user bubble (S4, chat-v3-subagent-streaming — user decision):
        // drop the gold tint + hairline; surface fill only, asymmetric 12/12/2/12
        // carve-out (rounded-userbubble, DESIGN.md §6), padding 14×18. NO border,
        // NO gold (NO_LINES + gold scarcity — presence comes from placement, not
        // tint).
        'bg-orion-surface text-orion-fg px-[18px] py-[14px] overflow-hidden rounded-userbubble',
        widthClass,
      )}
    >
      <p className="text-orion-md leading-normal m-0 break-words">{displayContent}</p>
    </div>
  )

  // Action row beneath the bubble, right-aligned to match it. Always present (a
  // prior hover-reveal made it impossible to find) but quiet — a small ghost copy
  // glyph. Copy is the only real affordance today: edit-and-resend and
  // fork-from-message are NOT wired features, so we render no dead buttons (per
  // the "only if the feature exists" rule). Image-only messages have nothing to
  // copy → no row.
  const actions = displayContent ? (
    <div className="mt-0.5 flex items-center justify-end gap-1">
      <CopyButton text={displayContent} variant="user" layout="inline" />
      <MessageActionsMenu text={displayContent} role="user" variant="user" />
    </div>
  ) : null

  if (visualAnnotation) {
    return (
      <article data-testid="user-message" className={cn('flex justify-end', className)}>
        <div
          data-testid="user-message-column"
          className="flex flex-col items-end max-w-[70%] min-w-0"
        >
          <VisualAnnotationPreview
            annotation={visualAnnotation}
            contentBlocks={contentBlocks}
          />
          {actions}
        </div>
      </article>
    )
  }

  // One right-aligned column (mockup .msg-user: flex-direction column,
  // align-items flex-end). The column owns the 85% cap; the bubble fills it.
  // Attachments lift ABOVE the bubble.
  return (
    <article data-testid="user-message" className={cn('flex justify-end', className)}>
      <div
        data-testid="user-message-column"
        className="flex flex-col items-end max-w-[70%] min-w-0"
      >
        {hasAttachments && <LazyMessageAttachments contentBlocks={contentBlocks} />}
        {displayContent && (
          <div className={hasAttachments ? 'mt-1.5' : undefined}>{bubble('max-w-full')}</div>
        )}
        {actions}
      </div>
    </article>
  )
}
