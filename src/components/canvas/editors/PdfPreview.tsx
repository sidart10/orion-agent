/**
 * PdfPreview - Read-only PDF viewer with zoom controls
 * Story 3.3: PDF Preview with Zoom Controls
 *
 * Uses react-pdf to render PDF pages. Supports zoom in/out/reset.
 * Converts Tauri file paths to asset:// URLs.
 */

'use client'

import { useState, useRef } from 'react'
import { Document, Page, pdfjs } from 'react-pdf'
import 'react-pdf/dist/Page/TextLayer.css'
import 'react-pdf/dist/Page/AnnotationLayer.css'
import { convertFileSrc } from '@tauri-apps/api/core'
import { useNativeTextSelection } from '@/hooks/useNativeTextSelection'
import { logger } from '@/lib/logger'

pdfjs.GlobalWorkerOptions.workerSrc = '/pdf.worker.min.mjs'

interface PdfPreviewProps {
  filePath: string
}

const ZOOM_STEP = 0.25
const MIN_SCALE = 0.25
const DEFAULT_SCALE = 1.0

export default function PdfPreview({ filePath }: PdfPreviewProps) {
  const [numPages, setNumPages] = useState<number | null>(null)
  const [scale, setScale] = useState(DEFAULT_SCALE)
  const [error, setError] = useState<string | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)

  useNativeTextSelection({ containerRef, sourceMode: 'pdf' })

  const fileUrl = convertFileSrc(filePath)

  function handleLoadSuccess({ numPages: n }: { numPages: number }) {
    setNumPages(n)
  }

  function handleLoadError(err: Error) {
    logger.error('PdfPreview: Failed to load PDF', err)
    setError('Failed to load PDF')
  }

  function zoomIn() {
    setScale((s) => s + ZOOM_STEP)
  }

  function zoomOut() {
    setScale((s) => Math.max(MIN_SCALE, s - ZOOM_STEP))
  }

  function zoomReset() {
    setScale(DEFAULT_SCALE)
  }

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center gap-2 p-2 border-b border-orion-border">
        <button
          aria-label="Zoom out"
          onClick={zoomOut}
          className="px-2 py-1 bg-orion-bg-tertiary text-orion-fg hover:bg-orion-border"
        >
          -
        </button>
        <button
          aria-label="Zoom in"
          onClick={zoomIn}
          className="px-2 py-1 bg-orion-bg-tertiary text-orion-fg hover:bg-orion-border"
        >
          +
        </button>
        <button
          aria-label="Reset zoom"
          onClick={zoomReset}
          className="px-2 py-1 bg-orion-bg-tertiary text-orion-fg hover:bg-orion-border text-sm"
        >
          {Math.round(scale * 100)}%
        </button>
        {numPages !== null && (
          <span className="ml-auto text-sm text-orion-fg-muted" data-testid="page-count">
            {numPages} {numPages === 1 ? 'page' : 'pages'}
          </span>
        )}
      </div>

      {error && (
        <div className="p-4 text-orion-error">{error}</div>
      )}

      <div
        ref={containerRef}
        data-testid="pdf-container"
        className="flex-1 overflow-y-auto p-4"
      >
        {numPages === null && !error && (
          <div data-testid="pdf-loading" className="animate-pulse text-orion-fg-muted">
            Loading...
          </div>
        )}

        <Document
          file={fileUrl}
          onLoadSuccess={handleLoadSuccess}
          onLoadError={handleLoadError}
        >
          {numPages !== null &&
            Array.from({ length: numPages }, (_, i) => (
              <div key={i + 1} className="mb-4">
                <Page pageNumber={i + 1} scale={scale} />
              </div>
            ))}
        </Document>
      </div>
    </div>
  )
}
