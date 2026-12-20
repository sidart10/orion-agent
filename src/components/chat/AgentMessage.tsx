/**
 * AgentMessage Component
 * Phase 2: Message Rendering
 * Plan B Cleanup: ActivityStreamV3 is now the only implementation
 *
 * Agent message with ActivityStreamV3 and optional ArtifactCard.
 */

'use client'

import { memo, useMemo, type ComponentPropsWithoutRef } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { convertFileSrc } from '@tauri-apps/api/core'
import { cn } from '@/lib/utils'
// Plan B Cleanup: Import types from shared activity-types, component from V3
import { type ActivityItem, type PermissionResponse as StreamPermissionResponse } from './activity-types'
import { ActivityStreamV3 } from './ActivityStreamV3'
import { segmentActivityStream } from './ActivityStreamV3/utils/segmentStream'
import { ArtifactCard, type ArtifactCardProps } from './ArtifactCard'
import { ClickableCode } from './ClickableCode'
import { ExecutableCodeBlock } from './ExecutableCodeBlock'
import { ClickableText } from './ClickableText'
import { useProjectDir } from '@/hooks/useProjectDir'
import { CopyButton } from './CopyButton'
import { MessageActionsMenu } from './MessageActionsMenu'
import { MessageFeedback } from './MessageFeedback'
import { type PermissionRequest, type PermissionResponse } from './permission'
import { logger } from '@/lib/logger'

export interface AgentMessageProps {
  /** Message content to display (markdown) */
  content: string
  /** Optional artifact card data */
  artifact?: Pick<ArtifactCardProps, 'type' | 'title' | 'preview'>
  /** Callback when artifact card is clicked */
  onArtifactClick?: () => void
  /** Whether the message is currently streaming */
  isStreaming?: boolean
  /** CSS class overrides */
  className?: string
  /** Callback when cancel is triggered */
  onCancel?: () => void
  /** Pending permission requests for this message (Phase 6: Epic A2) */
  pendingPermissions?: PermissionRequest[]
  /** Callback when user responds to permission request (Phase 6: Epic A2) */
  onPermissionRespond?: (response: PermissionResponse) => Promise<void>
  /** Activity stream for timeline UI - V3 is now the only implementation */
  activityStream?: ActivityItem[]
  /** Current output token count during streaming (Epic: Activity Stream Enhancements) */
  streamingOutputTokens?: number
  /** Callback to send a message to the conversation (for OAuth auto-continue) */
  onSendMessage?: (message: string) => void
  /** Completion stats for display after streaming ends */
  completionStats?: {
    costUsd: number
    tokenCount: number
    durationMs: number
    stopReason: string
  }
  /** Langfuse traceId for feedback (only on most recent completed message) */
  traceId?: string | null
  /** Conversation ID for feedback routing */
  conversationId?: string
}

/**
 * AgentMessage - Agent response with gold dot indicator
 *
 * Design specs:
 * - Gold dot indicator (w-1.5 h-1.5 bg-orion-gold)
 * - Cream background (#FAF8F5 = orion-bg)
 * - Dark text (#1A1A1A = orion-fg)
 * - Max width 85%
 * - Padding px-5 py-3.5
 * - Font 14px with relaxed line height
 * - ActivityStreamV3 for tool/thinking display
 * - Optional ArtifactCard below text
 *
 * Plan B Cleanup: Removed legacy ActivityIndicator path
 * Wrapped with React.memo for performance optimization during streaming.
 */
export const AgentMessage = memo(function AgentMessage({
  content,
  artifact,
  onArtifactClick,
  isStreaming,
  className,
  onCancel,
  pendingPermissions: _pendingPermissions,
  onPermissionRespond,
  activityStream,
  streamingOutputTokens: _streamingOutputTokens,
  onSendMessage,
  completionStats,
  traceId,
  conversationId,
}: AgentMessageProps) {
  const projectDir = useProjectDir()

  // Dynamic markdownComponents — memoized on projectDir to inject context into ClickableCode.
  // Identity only changes on project switch (rare), not during streaming (frequent).
  const markdownComponents = useMemo(() => ({
    code: (codeProps: ComponentPropsWithoutRef<'code'>) => {
      // Detect fenced bash/sh code blocks that are short enough to be executable
      const { className, children } = codeProps
      const langMatch = className?.match(/language-(\w+)/)
      const language = langMatch?.[1] ?? ''
      const isShell = ['bash', 'sh', 'shell', 'zsh'].includes(language)

      if (isShell && children) {
        const text = typeof children === 'string'
          ? children
          : Array.isArray(children) && children.length === 1 && typeof children[0] === 'string'
            ? children[0]
            : null

        if (text) {
          // Allow short commands (up to 3 non-comment lines — covers pipes and continuations)
          const meaningful = text.trim().split('\n').filter(l => l.trim() && !l.trim().startsWith('#'))
          if (meaningful.length <= 3) {
            return <ExecutableCodeBlock code={text} language={language} />
          }
        }
      }

      return <ClickableCode {...codeProps} projectDir={projectDir} />
    },
    // Override <pre> to pass through ExecutableCodeBlock without double-wrapping
    pre: ({ children, ...rest }: ComponentPropsWithoutRef<'pre'>) => {
      // When the child is an ExecutableCodeBlock, it provides its own container
      if (
        children &&
        typeof children === 'object' &&
        'type' in (children as React.ReactElement) &&
        (children as React.ReactElement).type === ExecutableCodeBlock
      ) {
        return <>{children}</>
      }
      return <pre {...rest}>{children}</pre>
    },
    p: (pProps: ComponentPropsWithoutRef<'p'>) => (
      <ClickableText {...pProps} projectDir={projectDir} />
    ),
    img: ({ src, alt, ...rest }: ComponentPropsWithoutRef<'img'>) => {
      // Convert local file paths to Tauri asset:// URLs so images render in WebView
      const srcStr = typeof src === 'string' ? src : undefined
      const resolvedSrc = srcStr && !srcStr.startsWith('http') && !srcStr.startsWith('data:')
        ? convertFileSrc(srcStr.startsWith('/') ? srcStr : `${projectDir}/${srcStr}`)
        : srcStr
      return <img src={resolvedSrc} alt={alt ?? ''} {...rest} className="max-w-full h-auto my-2" />
    },
  }), [projectDir])

  if (activityStream) {
    logger.debug('[AgentMessage] activityStream:', activityStream.length, 'items', activityStream.map(i => i.type))
  }

  return (
    <article
      data-testid="agent-message"
      className={cn('flex items-start gap-3', className)}
    >
      {/* Gold dot indicator - hidden when streaming (ActivityStreamV3 owns the indicator) */}
      {!(activityStream && activityStream.length > 0) && !isStreaming && (
        <span
          data-testid="agent-message-dot"
          className="w-1.5 h-1.5 bg-orion-gold mt-2 shrink-0"
          aria-hidden="true"
        />
      )}

      <div className="flex-1 min-w-0 space-y-1.5">
        {/* Segmented rendering: text bubbles + activity chains interleaved (Claude Code style) */}
        {activityStream && activityStream.length > 0 ? (
          (() => {
            const segments = segmentActivityStream(activityStream)
            // PRE-MORTEM FIX: Find last CHAIN index (not last segment) for cancel button
            const lastChainIdx = segments.reduce(
              (acc, seg, idx) => (seg.type === 'chain' ? idx : acc),
              -1
            )
            // Only the FINAL text segment is the answer — intermediate prose
            // between tool calls (e.g. "Calling the librarian now…") is not the
            // answer, so it gets no copy affordance (a mid-stream copy button
            // reads as noise / makes the final answer ambiguous).
            const lastTextIdx = segments.reduce(
              (acc, seg, idx) => (seg.type === 'text' ? idx : acc),
              -1
            )

            const segmentElements = segments.map((segment, idx) => {
              if (segment.type === 'text') {
                // Render text as standalone markdown bubble
                return (
                  <div
                    key={`text-${segment.item.id}`}
                    data-testid="inline-text-bubble"
                    className="py-2 max-w-[85%]"
                  >
                    <div className="prose prose-sm max-w-none text-orion-md leading-relaxed text-orion-fg [&>*:first-child]:mt-0 [&>*:last-child]:mb-0 [&_p]:my-2">
                      {segment.item.isPartial ? (
                        <div className="whitespace-pre-wrap break-words">
                          {segment.item.content}
                        </div>
                      ) : (
                        <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
                          {segment.item.content}
                        </ReactMarkdown>
                      )}
                      {segment.item.isPartial && segment.item.content.length > 0 && (
                        <span
                          // Gold block beam (DESIGN.md §10 Chat stream geometry) — shape
                          // + hard blink (already gold; orion-accent === orion-gold).
                          // Inline blink-cursor keyframe is reduced-motion-gated.
                          className="inline-block w-[0.55em] h-[1.05em] ml-0.5 align-text-bottom bg-orion-gold"
                          style={{ animation: 'blink-cursor 1s steps(1, end) infinite' }}
                          aria-label="Typing"
                          data-testid="streaming-cursor"
                        />
                      )}
                    </div>
                    {/* Copy below the text — ONLY on the final text segment (the
                        answer), left-aligned to match the agent column. Hidden
                        while streaming and on intermediate prose. */}
                    {!segment.item.isPartial && idx === lastTextIdx && (
                      <div className="mt-0.5 flex items-center gap-1">
                        <CopyButton text={segment.item.content} layout="inline" />
                        <MessageActionsMenu text={segment.item.content} role="assistant" />
                      </div>
                    )}
                  </div>
                )
              } else {
                // Render activity chain (tools, thinking, questions, etc.)
                return (
                  <ActivityStreamV3
                    key={`chain-${idx}`}
                    items={segment.items}
                    isStreaming={isStreaming ?? false}
                    defaultCollapsed={true}
                    // PRE-MORTEM FIX: Pass onCancel to last CHAIN, not last segment
                    onCancel={idx === lastChainIdx ? onCancel : undefined}
                    completionStats={idx === lastChainIdx ? completionStats : undefined}
                    onSendMessage={onSendMessage}
                    onPermissionRespond={
                      onPermissionRespond
                        ? async (response: StreamPermissionResponse) => {
                            await onPermissionRespond({
                              requestId: response.requestId,
                              decision: response.decision,
                              persistence: response.persistence,
                            })
                          }
                        : undefined
                    }
                  />
                )
              }
            })

            return segmentElements
          })()
        ) : content ? (
          // No activity stream - just render content as bubble
          <div
            data-testid="agent-message-bubble"
            className="py-2 max-w-[85%]"
          >
            <div className="prose prose-sm max-w-none text-orion-md leading-relaxed text-orion-fg [&>*:first-child]:mt-0 [&>*:last-child]:mb-0 [&_p]:my-2">
              <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>{content}</ReactMarkdown>
            </div>
            {/* Copy below the text, left-aligned (same small always-on ghost glyph
                as the user bubble). */}
            <div className="mt-0.5 flex items-center gap-1">
              <CopyButton text={content} layout="inline" />
              <MessageActionsMenu text={content} role="assistant" />
            </div>
          </div>
        ) : null}

        {/* Streaming cursor now inside text bubble - removed separate indicator to prevent confusion */}

        {/* Optional ArtifactCard */}
        {artifact && (
          <ArtifactCard
            type={artifact.type}
            title={artifact.title}
            preview={artifact.preview}
            onClick={onArtifactClick}
          />
        )}
        {/* Langfuse feedback thumbs up/down */}
        {traceId && conversationId && !isStreaming && (
          <MessageFeedback traceId={traceId} conversationId={conversationId} className="mt-2" />
        )}
      </div>
    </article>
  )
})
