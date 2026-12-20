/**
 * PDFPreviewDialog Component
 * Epic: File Upload — Phase 9.5: PDF Download/Open Mechanism
 *
 * Lazy-loaded in-app PDF viewer dialog using react-pdf.
 * Separated from PDFAttachmentActions to avoid pulling react-pdf
 * at import time (which breaks test environments).
 */

'use client'

import { useState, useEffect, useRef, useCallback } from 'react'
import { X, Download } from 'lucide-react'
import { Document, Page, pdfjs } from 'react-pdf'
import { logger } from '@/lib/logger'

pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs'

interface PDFPreviewDialogProps {
  data: string
  mediaType: string
  filename: string
  onClose: () => void
}

export default function PDFPreviewDialog({
  data,
  mediaType,
  filename,
  onClose,
}: PDFPreviewDialogProps) {
  const [numPages, setNumPages] = useState<number | null>(null)
  // The previous version only logged on load failure, so a bad/locked/oversized
  // PDF (or a render that never resolves) left a silent blank dialog — read by
  // the user as "it just errored out". Track the failure and surface it with a
  // download fallback so the file is never a dead end.
  const [loadError, setLoadError] = useState<string | null>(null)
  const settled = useRef(false)

  const dataUrl = `data:${mediaType};base64,${data}`

  // Watchdog: if neither onLoadSuccess nor onLoadError fires within 15s, treat
  // it as a failure rather than hanging on a blank pane forever.
  useEffect(() => {
    const t = setTimeout(() => {
      if (!settled.current) {
        setLoadError('The preview timed out. The PDF may be very large or could not be rendered here.')
      }
    }, 15000)
    return () => clearTimeout(t)
  }, [])

  // Handle Escape to close
  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [onClose])

  const handleDownload = useCallback(() => {
    try {
      const byteChars = atob(data)
      const byteNumbers = new Array(byteChars.length)
      for (let i = 0; i < byteChars.length; i++) byteNumbers[i] = byteChars.charCodeAt(i)
      const blob = new Blob([new Uint8Array(byteNumbers)], { type: mediaType })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch (err) {
      logger.error('PDFPreviewDialog: download fallback failed', err)
    }
  }, [data, mediaType, filename])

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-[100] flex items-center justify-center"
    >
      {/* Backdrop (media overlay — black/80 is an intentional exception) */}
      <div className="absolute inset-0 bg-black/80" onClick={onClose} />

      {/* Dialog content */}
      <div className="relative z-10 bg-orion-surface shadow-xl max-w-3xl max-h-[90vh] w-full mx-4 flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-orion-border">
          <span className="text-sm font-medium text-orion-fg truncate">{filename}</span>
          <button
            type="button"
            aria-label="Close preview"
            onClick={onClose}
            className="p-1 hover:bg-orion-bg-tertiary text-orion-muted hover:text-orion-fg"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* PDF content */}
        <div className="flex-1 overflow-y-auto p-4">
          {loadError ? (
            <div
              data-testid="pdf-preview-error"
              className="flex flex-col items-center justify-center gap-3 py-16 text-center"
            >
              <p className="text-sm text-orion-fg">This PDF couldn&apos;t be previewed in-app.</p>
              <p className="max-w-md text-[11px] text-orion-fg-muted">{loadError}</p>
              <button
                type="button"
                onClick={handleDownload}
                className="mt-1 inline-flex items-center gap-1.5 bg-orion-gold px-3 py-1.5 text-[13px] font-medium text-[#1A1A1A]"
              >
                <Download className="h-3.5 w-3.5" />
                Download instead
              </button>
            </div>
          ) : (
            <Document
              file={dataUrl}
              loading={
                <div className="py-16 text-center text-sm text-orion-fg-muted">Loading preview…</div>
              }
              error={
                <div className="py-16 text-center text-sm text-orion-fg-muted">
                  This PDF couldn&apos;t be rendered.
                </div>
              }
              onLoadSuccess={({ numPages: n }) => {
                settled.current = true
                setNumPages(n)
              }}
              onLoadError={(err) => {
                settled.current = true
                logger.error('PDFPreviewDialog: PDF load failed', err)
                setLoadError(err?.message || 'The PDF could not be rendered.')
              }}
            >
              {numPages !== null &&
                Array.from({ length: numPages }, (_, i) => (
                  <div key={i + 1} className="mb-4">
                    <Page pageNumber={i + 1} scale={1.0} />
                  </div>
                ))}
            </Document>
          )}
        </div>
      </div>
    </div>
  )
}
