/**
 * QuestionItemV3 - AskUserQuestion display in activity stream
 *
 * Shows when a question is pending/completed/skipped during a conversation.
 * The actual question UI is rendered separately inline; this just shows
 * the activity item status.
 */

import { memo } from 'react'
import { Icon } from '@iconify/react'
import { stripInlineMarkdown } from '@a2ui-runtime/renderer/inline-markdown'
import { cn } from '@/lib/utils'

export interface QuestionItemV3Props {
  /** Question text (first question if multiple) */
  questionText: string
  /** Status of the question */
  status: 'pending' | 'completed' | 'skipped'
  /** Answer (if completed) */
  answer?: string
  className?: string
}

export const QuestionItemV3 = memo(function QuestionItemV3({
  questionText,
  status,
  answer,
  className,
}: QuestionItemV3Props) {
  return (
    <div
      className={cn(
        'flex items-center gap-3 py-0.5 min-h-[24px]',
        className
      )}
      data-testid="question-item-v3"
    >
      {/* Status icon */}
      {status === 'pending' && (
        <Icon
          icon="lucide:help-circle"
          className="w-3 h-3 text-orion-gold animate-pulse shrink-0"
        />
      )}
      {status === 'completed' && (
        <Icon
          icon="lucide:check-circle"
          className="w-3 h-3 text-orion-success shrink-0"
        />
      )}
      {status === 'skipped' && (
        <Icon
          icon="lucide:skip-forward"
          className="w-3 h-3 text-orion-fg-muted shrink-0"
        />
      )}

      {/* Status kicker — uppercase, tracked, muted/gold (mockup .submitted-kicker) */}
      {status === 'pending' && (
        <span className="text-orion-gold text-[9px] uppercase tracking-[0.12em] shrink-0">
          Awaiting response
        </span>
      )}
      {status === 'completed' && (
        <span className="text-orion-fg-muted text-[9px] uppercase tracking-[0.12em] shrink-0">
          Answered
        </span>
      )}
      {status === 'skipped' && (
        <span className="text-orion-fg-muted text-[9px] uppercase tracking-[0.12em] shrink-0">
          Skipped
        </span>
      )}

      {/* Question/answer summary (mockup .submitted-answer). The "→ answer"
          arrow is only rendered for a completed question that has an answer —
          tests QI-010/017/018 assert NO arrow otherwise. */}
      {/* Markers stripped BEFORE truncation — a cut mid-token would orphan
          a `**` pair and re-introduce the literal-asterisk artifact. */}
      <span className="text-[12px] text-orion-fg-muted truncate flex-1 min-w-0">
        {truncateQuestion(stripInlineMarkdown(questionText), 50)}
        {status === 'completed' && answer && (
          <span className="text-orion-fg ml-1">→ {stripInlineMarkdown(answer)}</span>
        )}
      </span>
    </div>
  )
})

/**
 * Truncate question text for display
 */
function truncateQuestion(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text
  return text.slice(0, maxLen - 3) + '...'
}

export default QuestionItemV3
