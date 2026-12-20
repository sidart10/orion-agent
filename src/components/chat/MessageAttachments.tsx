/**
 * MessageAttachments Component
 * Epic: File Upload — Phase 9: Message Display
 *
 * Renders attached images and PDFs inside chat message bubbles.
 * Pure presentational — takes contentBlocks as prop, no store access.
 */

'use client'

import { useState } from 'react'
import { FileText, AlertTriangle } from 'lucide-react'
import type {
  ContentBlockParam,
  ImageBlockParam,
  DocumentBlockParam,
} from '@/lib/sdk/content-blocks'
import { isImageBlockParam, isDocumentBlockParam } from '@/lib/sdk/content-blocks'
import { ImageLightbox } from './ImageLightbox'
import { PDFAttachmentActions } from './PDFAttachmentActions'

export interface MessageAttachmentsProps {
  contentBlocks: ContentBlockParam[]
  /** Optional filenames for alt text (parallel array, same order as contentBlocks) */
  filenames?: string[]
}

function getImageSrc(block: ImageBlockParam): string | null {
  try {
    if (block.source.type === 'base64') {
      if (!block.source.data) return null
      return `data:${block.source.media_type};base64,${block.source.data}`
    }
    return block.source.url
  } catch {
    return null
  }
}

function BrokenAttachmentPlaceholder() {
  return (
    <div
      data-testid="broken-attachment"
      className="flex items-center gap-2 rounded-card bg-orion-bg-tertiary px-3 py-2 border border-orion-border text-orion-muted"
    >
      <AlertTriangle className="h-4 w-4 shrink-0" />
      <span className="text-xs">Attachment unavailable</span>
    </div>
  )
}

export function MessageAttachments({ contentBlocks, filenames }: MessageAttachmentsProps) {
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null)

  // Separate image and document blocks, ignoring text blocks
  const imageBlocks: { block: ImageBlockParam; originalIndex: number }[] = []
  const docBlocks: { block: DocumentBlockParam; originalIndex: number }[] = []

  for (let i = 0; i < contentBlocks.length; i++) {
    const block = contentBlocks[i]
    if (isImageBlockParam(block)) {
      imageBlocks.push({ block, originalIndex: i })
    } else if (isDocumentBlockParam(block)) {
      docBlocks.push({ block, originalIndex: i })
    }
  }

  // Nothing to render if no media blocks
  if (imageBlocks.length === 0 && docBlocks.length === 0) {
    return null
  }

  const useGrid = imageBlocks.length > 1

  // The image grid caps at six
  // thumbnails; the remainder collapses into a "+N more" chip. Slicing from 0
  // keeps grid indices aligned with imageBlocks indices, so the lightbox lookup
  // below stays correct.
  const MAX_GRID_IMAGES = 6
  const visibleImageBlocks = useGrid ? imageBlocks.slice(0, MAX_GRID_IMAGES) : imageBlocks
  const overflowCount = useGrid ? Math.max(0, imageBlocks.length - MAX_GRID_IMAGES) : 0

  return (
    <div className="mt-2 space-y-2">
      {/* Images */}
      {imageBlocks.length > 0 && (
        useGrid ? (
          <div className="max-w-[320px] ml-auto">
            <div data-testid="image-grid" className="grid grid-cols-3 gap-1">
              {visibleImageBlocks.map(({ block, originalIndex }, i) => {
                const src = getImageSrc(block)
                if (!src) return <BrokenAttachmentPlaceholder key={`img-${i}`} />
                return (
                  <button
                    key={`img-${i}`}
                    type="button"
                    className="relative overflow-hidden rounded-6 border border-orion-border aspect-square cursor-pointer hover:opacity-90 transition-opacity"
                    onClick={() => setLightboxIndex(i)}
                  >
                    <img
                      src={src}
                      alt={filenames?.[originalIndex] ?? 'Attached image'}
                      className="w-full h-full object-cover"
                    />
                  </button>
                )
              })}
            </div>
            {overflowCount > 0 && (
              <div className="flex justify-end mt-1">
                <span className="inline-flex items-center rounded-pill border border-orion-border bg-orion-bg-tertiary px-2.5 py-1 text-[11px] text-orion-fg-muted">
                  +{overflowCount} more
                </span>
              </div>
            )}
          </div>
        ) : (() => {
          const src = getImageSrc(imageBlocks[0].block)
          if (!src) return <BrokenAttachmentPlaceholder />
          // A single image is a
          // 260×160 right-aligned preview with an optional bottom-left filename
          // overlay. The overlay only renders when a real filename is threaded
          // (available-only) — falling back to "Attached image" as overlay text
          // would be noise, so it's gated.
          const label = filenames?.[imageBlocks[0].originalIndex]
          return (
            <div className="flex justify-end">
              <button
                type="button"
                className="relative overflow-hidden rounded-10 border border-orion-border w-[260px] h-[160px] max-w-full cursor-pointer hover:opacity-90 transition-opacity"
                onClick={() => setLightboxIndex(0)}
              >
                <img
                  src={src}
                  alt={label ?? 'Attached image'}
                  className="w-full h-full object-cover"
                />
                {label && (
                  <span className="absolute bottom-2 left-2.5 rounded-2 bg-black/55 px-[7px] py-0.5 text-[10px] text-white/85">
                    {label}
                  </span>
                )}
              </button>
            </div>
          )
        })()
      )}

      {/* PDFs */}
      {docBlocks.map(({ block, originalIndex }, i) => {
        const filename = filenames?.[originalIndex] ?? 'Document.pdf'
        return (
          <div
            key={`pdf-${i}`}
            data-testid="pdf-card"
            role="group"
            aria-label={`PDF attachment: ${filename}`}
            className="flex items-center gap-3 rounded-card bg-orion-bg-tertiary px-3 py-2 border border-orion-border"
          >
            <FileText className="h-5 w-5 text-orion-muted shrink-0" />
            <span className="text-sm text-orion-fg truncate flex-1">{filename}</span>
            <PDFAttachmentActions
              data={block.source.data}
              mediaType={block.source.media_type}
              filename={filename}
            />
          </div>
        )
      })}

      {/* Lightbox for image zoom */}
      {lightboxIndex !== null && imageBlocks[lightboxIndex] && (
        <ImageLightbox
          src={getImageSrc(imageBlocks[lightboxIndex].block) ?? ''}
          alt={filenames?.[imageBlocks[lightboxIndex].originalIndex] ?? 'Attached image'}
          isOpen={true}
          onClose={() => setLightboxIndex(null)}
        />
      )}
    </div>
  )
}
