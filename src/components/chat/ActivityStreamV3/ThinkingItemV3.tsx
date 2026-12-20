'use client'

/**
 * ThinkingItemV3 — collapsed thinking pill that mirrors the tool rows.
 *
 * Collapsed by default to a quiet one-line row identical in shape to ToolItemV3:
 *   "Thinking  <hint>                       ▶"
 * (chevron on the RIGHT, rotates open). Click the row to expand the full
 * reasoning inline (Inter 12.5px, orion-fg-subtle). Streaming: gold "Thinking"
 * label + a gold 1ch blink beam (replaces the shimmer).
 *
 * The parent ActivityStreamV3 still controls whether the item is shown at all.
 */

import { memo, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { cn } from '@/lib/utils'

export interface ThinkingItemV3Props {
  /** The thinking text content */
  content: string
  /** Gold blink beam + gold label while true */
  isStreaming?: boolean
  /** Additional class names */
  className?: string
}

// Gold 1ch blink beam. Reuses the existing
// `blink-cursor` keyframe; applied inline so it's reduced-motion-gated by the
// global prefers-reduced-motion CSS reset.
const BEAM_CLASS = 'inline-block w-[1ch] h-[1em] bg-orion-gold ml-0.5 align-text-bottom shrink-0'
const BEAM_STYLE: React.CSSProperties = { animation: 'blink-cursor 1s steps(1, end) infinite' }

export const ThinkingItemV3 = memo(function ThinkingItemV3({
  content,
  isStreaming,
  className,
}: ThinkingItemV3Props) {
  // Collapsed by default — a quiet one-line "Thinking  <hint>  ▶" row that
  // mirrors the tool rows (chevron on the right). Click to expand the reasoning.
  const [isExpanded, setIsExpanded] = useState(false)
  // One-line preview — strip markdown markers (**bold**, _em_, `code`, # heads)
  // so the collapsed hint reads as clean prose, not raw syntax.
  const hint = (content || '')
    .split('\n')[0]
    .replace(/[*_`#~]/g, '')
    .slice(0, 90)

  return (
    <div className={cn('tool-row', className)} data-testid="thinking-item-v3">
      {/* Collapsed row — same shape as ToolItemV3's button: flex, gap-2, py-1,
          hover tint, with the expand chevron pushed to the right by ml-auto. */}
      <button
        type="button"
        onClick={() => setIsExpanded((v) => !v)}
        className="flex items-center gap-2 py-1 w-full text-left cursor-pointer hover:bg-orion-gold/5"
      >
        {/* "Thinking" plays the tool-name role — 11px, muted (gold while streaming). */}
        <span
          className={cn(
            'text-[13px] shrink-0',
            isStreaming ? 'text-orion-gold' : 'text-orion-fg-muted',
          )}
        >
          Thinking
        </span>

        {/* Collapsed hint — the args-preview role (same styling as a tool's args). */}
        {!isExpanded && hint && (
          <span className="text-[12px] truncate max-w-[200px] text-orion-fg-subtle">
            {hint}
          </span>
        )}
        {isStreaming && !isExpanded && (
          <span aria-hidden="true" className={BEAM_CLASS} style={BEAM_STYLE} />
        )}

        {/* Expand chevron — right side, identical to the tool rows. */}
        <span
          className={cn(
            'ml-auto text-[7px] text-orion-fg-faint transition-transform duration-150',
            isExpanded && 'rotate-90',
          )}
          aria-hidden="true"
          data-testid="thinking-chevron"
        >
          ▶
        </span>
      </button>

      {/* Expanded reasoning — indented to match the tool detail block (ml-[27px]). */}
      {isExpanded && (
        <div className="mt-2 mb-2 ml-[27px]">
          <div
            data-testid="thinking-body"
            className="text-[13px] leading-relaxed text-orion-fg-subtle break-words [&>*:first-child]:mt-0 [&>*:last-child]:mb-0 [&_p]:my-1 [&_strong]:font-semibold [&_strong]:text-orion-fg-muted [&_em]:not-italic [&_code]:text-[11.5px] [&_ul]:my-1 [&_ul]:list-disc [&_ul]:pl-4 [&_ol]:my-1 [&_ol]:list-decimal [&_ol]:pl-4 [&_li]:my-0.5"
          >
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{content}</ReactMarkdown>
          </div>
          {isStreaming && (
            <span aria-hidden="true" className={cn(BEAM_CLASS, 'mt-1')} style={BEAM_STYLE} />
          )}
        </div>
      )}
    </div>
  )
})
