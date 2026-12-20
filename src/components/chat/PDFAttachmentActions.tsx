/**
 * PDFAttachmentActions Component
 * Epic: File Upload — Phase 9.5: PDF Download/Open Mechanism
 *
 * Action buttons for PDF attachments in chat messages:
 * - Preview: Opens in-app PDF viewer dialog (react-pdf, lazy-loaded)
 * - Download: Creates blob download via anchor element
 *
 * react-pdf is lazy-loaded to avoid breaking test environments
 * that import this component transitively (UserMessage → MessageAttachments → here).
 */

'use client'

import { useState, useCallback, lazy, Suspense } from 'react'
import { Eye, Download } from 'lucide-react'
import { logger } from '@/lib/logger'

import { WidgetErrorBoundary } from './WidgetErrorBoundary'

// Lazy-load the PDF preview dialog to avoid pulling react-pdf at import time
const PDFPreviewDialog = lazy(() => import('./PDFPreviewDialog'))

export interface PDFAttachmentActionsProps {
  /** Base64-encoded PDF data */
  data: string
  /** MIME type (should be application/pdf) */
  mediaType: string
  /** Display filename */
  filename?: string
}

export function PDFAttachmentActions({
  data,
  mediaType,
  filename = 'Document.pdf',
}: PDFAttachmentActionsProps) {
  const [showPreview, setShowPreview] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handlePreview = useCallback(() => {
    setShowPreview(true)
    setError(null)
  }, [])

  const handleDownload = useCallback(() => {
    try {
      // Decode base64 to binary
      const byteChars = atob(data)
      const byteNumbers = new Array(byteChars.length)
      for (let i = 0; i < byteChars.length; i++) {
        byteNumbers[i] = byteChars.charCodeAt(i)
      }
      const byteArray = new Uint8Array(byteNumbers)
      const blob = new Blob([byteArray], { type: mediaType })

      // Create download link
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      a.click()

      // Cleanup after brief delay
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (err) {
      logger.error('PDFAttachmentActions: download failed', err)
      setError('Download failed')
    }
  }, [data, mediaType, filename])

  return (
    <>
      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          aria-label="Preview PDF"
          onClick={handlePreview}
          className="p-1 rounded-4 hover:bg-orion-bg-tertiary text-orion-muted hover:text-orion-fg transition-colors"
        >
          <Eye className="h-4 w-4" />
        </button>
        <button
          type="button"
          aria-label="Download PDF"
          onClick={handleDownload}
          className="p-1 rounded-4 hover:bg-orion-bg-tertiary text-orion-muted hover:text-orion-fg transition-colors"
        >
          <Download className="h-4 w-4" />
        </button>
      </div>

      {/* Error message */}
      {error && (
        <span className="text-[11px] text-orion-error ml-1">{error}</span>
      )}

      {/* In-app PDF Preview Dialog (lazy-loaded). The error boundary catches a
          hard render throw from react-pdf (load failures are handled inside the
          dialog) so a broken preview degrades to a download instead of taking
          out the message/app. */}
      {showPreview && (
        <WidgetErrorBoundary
          fallback={
            <div role="dialog" aria-modal="true" className="fixed inset-0 z-[100] flex items-center justify-center">
              <div className="absolute inset-0 bg-black/80" onClick={() => setShowPreview(false)} />
              <div className="relative z-10 mx-4 flex w-full max-w-sm flex-col items-center gap-3 bg-orion-surface p-6 text-center shadow-xl">
                <p className="text-sm text-orion-fg">Couldn&apos;t open the preview for this PDF.</p>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={handleDownload}
                    className="inline-flex items-center gap-1.5 bg-orion-gold px-3 py-1.5 text-[13px] font-medium text-[#1A1A1A]"
                  >
                    <Download className="h-3.5 w-3.5" />
                    Download
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowPreview(false)}
                    className="px-3 py-1.5 text-[13px] text-orion-fg-muted hover:text-orion-fg"
                  >
                    Close
                  </button>
                </div>
              </div>
            </div>
          }
        >
          <Suspense fallback={
            <div role="dialog" aria-modal="true" className="fixed inset-0 z-[100] flex items-center justify-center">
              <div className="absolute inset-0 bg-black/80" />
              <div className="relative z-10 text-orion-fg">Loading PDF viewer...</div>
            </div>
          }>
            <PDFPreviewDialog
              data={data}
              mediaType={mediaType}
              filename={filename}
              onClose={() => setShowPreview(false)}
            />
          </Suspense>
        </WidgetErrorBoundary>
      )}
    </>
  )
}
