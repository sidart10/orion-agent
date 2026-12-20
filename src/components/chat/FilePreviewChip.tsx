'use client'

import { X, FileText, Image as ImageIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { formatSize } from '@/lib/format-utils'
import type { Attachment } from '@/stores/attachmentStore'

export interface FilePreviewChipProps {
  attachment: Attachment
  onRemove: (id: string) => void
  onRetry?: (id: string) => void
}

/**
 * Composer attachment chip — v3 `.att-chip` pill.
 *
 * Status drives the pill skin:
 * - 'encoding': gold-tinted pill + thin gold progress rail (mockup state 4).
 * - 'ready':    neutral pill with `name · size`.
 * - 'error':    recoverable encode failure → red pill + struck name + retry.
 * - 'rejected': validation refusal → red pill + struck name, NO retry.
 *
 * Both problem states surface the friendly message from `attachment.error` on a
 * red error line BELOW the pill (mockup `.att-error-line`). The chip stays
 * visible in every state — the backend never deletes it on failure (TASK-001).
 */
export function FilePreviewChip({ attachment, onRemove, onRetry }: FilePreviewChipProps) {
  const isError = attachment.status === 'error'
  const isRejected = attachment.status === 'rejected'
  const isEncoding = attachment.status === 'encoding'
  const isProblem = isError || isRejected
  const isImage = attachment.type === 'image'
  const TypeIcon = isImage ? ImageIcon : FileText

  return (
    <div className="flex flex-col gap-1 min-w-0">
      <div
        data-testid="file-preview-chip"
        className={cn(
          'inline-flex items-center gap-1.5 rounded-pill border px-2.5 py-1 max-w-[200px]',
          // Full `border-orion-gold` (not /opacity — the gold opacity-border
          // variant renders white; see chunk-2 handoff gotcha #2).
          isEncoding && 'bg-orion-gold/[0.08] border-orion-gold',
          isProblem && 'bg-orion-error/10 border-orion-error',
          !isEncoding && !isProblem && 'bg-orion-bg-tertiary border-orion-border'
        )}
      >
        {/* Thumbnail (real image preview) or per-type icon */}
        {isImage && attachment.thumbnailUrl ? (
          <img
            src={attachment.thumbnailUrl}
            alt={attachment.filename}
            className="h-4 w-4 rounded-2 object-cover shrink-0"
          />
        ) : (
          <span
            data-testid={isImage ? undefined : 'pdf-icon'}
            className={cn(
              'flex h-4 w-4 items-center justify-center shrink-0',
              isEncoding ? 'text-orion-gold' : isProblem ? 'text-orion-error' : 'text-orion-fg-muted'
            )}
          >
            <TypeIcon className="h-3.5 w-3.5" />
          </span>
        )}

        {/* Filename — struck through when rejected/errored (mockup .att-chip-name) */}
        <span
          data-testid="filename"
          className={cn(
            'truncate max-w-[120px] text-[11px]',
            isProblem
              ? 'text-orion-error line-through'
              : isEncoding
                ? 'text-orion-fg'
                : 'text-orion-fg-muted'
          )}
        >
          {attachment.filename}
        </span>

        {/* Upload rail (encoding) OR size (ready) */}
        {isEncoding ? (
          <span
            data-testid="loading-spinner"
            aria-label="Encoding"
            className="relative h-[3px] w-10 shrink-0 overflow-hidden rounded-pill bg-orion-bg-tertiary"
          >
            <span className="absolute inset-y-0 left-0 w-2/3 bg-orion-gold animate-pulse" />
          </span>
        ) : !isProblem && attachment.size > 0 ? (
          <span className="shrink-0 text-[10px] text-orion-fg-subtle tabular-nums">
            · {formatSize(attachment.size)}
          </span>
        ) : null}

        {/* AI-WITH-YOU seam: an oversized image auto-compressed to fit the 5MB
            cap surfaces a small, subtle note so the edit is never silent. */}
        {attachment.compressed && (
          <span
            data-testid="compressed-note"
            className="shrink-0 text-orion-fg-muted text-[10px]"
          >
            compressed to fit
          </span>
        )}

        {/* Remove */}
        <button
          type="button"
          onClick={() => onRemove(attachment.id)}
          aria-label="Remove attachment"
          className="ml-0.5 flex h-4 w-4 shrink-0 items-center justify-center text-orion-fg-muted hover:text-orion-fg"
        >
          <X className="h-3 w-3" />
        </button>
      </div>

      {/* Error line below the pill (mockup .att-error-line). Friendly message
          from the store (already humanized); raw codes are never shown. Retry
          only for recoverable encode errors — a rejected file is not retryable. */}
      {isProblem && attachment.error && (
        <div className="flex items-center gap-2 pl-1 text-[11px] text-orion-error">
          <span className="truncate max-w-[200px]">{attachment.error}</span>
          {isError && onRetry && (
            <button
              type="button"
              onClick={() => onRetry(attachment.id)}
              aria-label="Retry encoding"
              data-testid="retry-button"
              className="shrink-0 text-orion-fg-muted underline underline-offset-2 hover:text-orion-fg"
            >
              Retry
            </button>
          )}
        </div>
      )}
    </div>
  )
}
