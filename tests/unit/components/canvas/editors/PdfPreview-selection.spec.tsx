/**
 * PdfPreview Selection Integration Tests
 * Phase 4: PDF Text Selection via useNativeTextSelection hook
 *
 * PDF.js renders a transparent text layer that supports native window.getSelection().
 * The useNativeTextSelection hook handles this automatically. We verify the hook
 * is integrated with sourceMode 'pdf'.
 */

import React from 'react'
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/react'

// Mock react-pdf
const { mockPdfConfig } = vi.hoisted(() => ({
  mockPdfConfig: { suppressLoad: false },
}))

let useEffectRef: typeof React.useEffect

vi.mock('react-pdf', () => ({
  Document: ({
    children,
    onLoadSuccess,
  }: {
    children?: React.ReactNode
    file: string | { url: string }
    onLoadSuccess?: (pdf: { numPages: number }) => void
    onLoadError?: (error: Error) => void
  }) => {
    useEffectRef(() => {
      if (!mockPdfConfig.suppressLoad) {
        onLoadSuccess?.({ numPages: 1 })
      }
    }, [])
    return <div data-testid="pdf-document">{children}</div>
  },
  Page: ({ pageNumber }: { pageNumber: number }) => (
    <div data-testid={`pdf-page-${pageNumber}`}>Page {pageNumber}</div>
  ),
  pdfjs: { GlobalWorkerOptions: { workerSrc: '' } },
}))

vi.mock('@tauri-apps/api/core', () => ({
  convertFileSrc: vi.fn((path: string) => `asset://localhost/${encodeURIComponent(path)}`),
  invoke: vi.fn(),
}))

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), info: vi.fn(), debug: vi.fn(), warn: vi.fn() },
}))

// Spy on the native text selection hook
const mockUseNativeTextSelection = vi.fn()
vi.mock('@/hooks/useNativeTextSelection', () => ({
  useNativeTextSelection: (...args: unknown[]) => mockUseNativeTextSelection(...args),
}))

import PdfPreview from '@/components/canvas/editors/PdfPreview'

useEffectRef = React.useEffect

describe('PdfPreview - Text Selection Integration', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockPdfConfig.suppressLoad = false
  })

  test('integrates useNativeTextSelection hook', () => {
    render(<PdfPreview filePath="/tmp/test.pdf" />)
    expect(mockUseNativeTextSelection).toHaveBeenCalled()
  })

  test('passes sourceMode "pdf" to useNativeTextSelection', () => {
    render(<PdfPreview filePath="/tmp/test.pdf" />)
    expect(mockUseNativeTextSelection).toHaveBeenCalledWith(
      expect.objectContaining({ sourceMode: 'pdf' }),
    )
  })

  test('passes a containerRef to useNativeTextSelection', () => {
    render(<PdfPreview filePath="/tmp/test.pdf" />)
    const args = mockUseNativeTextSelection.mock.calls[0][0]
    // containerRef should be an object with a current property (React ref)
    expect(args.containerRef).toBeDefined()
    expect(args.containerRef).toHaveProperty('current')
  })

  test('containerRef is attached to a scrollable container element', () => {
    render(<PdfPreview filePath="/tmp/test.pdf" />)
    const args = mockUseNativeTextSelection.mock.calls[0][0]
    const refElement = args.containerRef.current
    // After render, the ref should point to a real DOM element
    expect(refElement).toBeInstanceOf(HTMLElement)
  })
})
