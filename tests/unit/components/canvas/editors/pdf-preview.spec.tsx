/**
 * PdfPreview Unit Tests
 * Story 3.3: PDF Preview with Zoom Controls
 *
 * Tests for the PDF preview component using react-pdf.
 * RED phase: Components do NOT exist yet — all tests should fail.
 */

import React from 'react'
import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

// Mock react-pdf — use vi.hoisted so variables are available inside hoisted vi.mock factory
const { mockOnLoadSuccess, mockOnLoadError, mockPdfConfig } = vi.hoisted(() => ({
  mockOnLoadSuccess: vi.fn(),
  mockOnLoadError: vi.fn(),
  mockPdfConfig: { suppressLoad: false },
}))

// We store the useEffect reference after React is imported
let useEffectRef: typeof React.useEffect

vi.mock('react-pdf', () => ({
  Document: ({
    children,
    file,
    onLoadSuccess,
    onLoadError,
  }: {
    children?: React.ReactNode
    file: string | { url: string }
    onLoadSuccess?: (pdf: { numPages: number }) => void
    onLoadError?: (error: Error) => void
  }) => {
    // Store callbacks so tests can override behavior
    mockOnLoadSuccess.mockImplementation(onLoadSuccess!)
    mockOnLoadError.mockImplementation(onLoadError!)

    // Use the real React.useEffect (assigned after React import) to fire
    // onLoadSuccess after the initial render, simulating PDF load
    useEffectRef(() => {
      if (!mockPdfConfig.suppressLoad) {
        onLoadSuccess?.({ numPages: 3 })
      }
    }, [])

    return (
      <div
        data-testid="pdf-document"
        data-file={typeof file === 'string' ? file : 'object'}
      >
        {children}
      </div>
    )
  },
  Page: ({
    pageNumber,
    scale,
  }: {
    pageNumber: number
    scale?: number
  }) => (
    <div data-testid={`pdf-page-${pageNumber}`} data-scale={scale ?? 1.0}>
      Page {pageNumber}
    </div>
  ),
  pdfjs: { GlobalWorkerOptions: { workerSrc: '' } },
}))

// Mock Tauri — use vi.hoisted
const { mockConvertFileSrc } = vi.hoisted(() => ({
  mockConvertFileSrc: vi.fn(
    (path: string) => `asset://localhost/${encodeURIComponent(path)}`,
  ),
}))

vi.mock('@tauri-apps/api/core', () => ({
  convertFileSrc: mockConvertFileSrc,
  invoke: vi.fn(),
}))

// Mock logger
vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), info: vi.fn(), debug: vi.fn(), warn: vi.fn() },
}))

import PdfPreview from '@/components/canvas/editors/PdfPreview'

// Assign useEffectRef after React is imported (vi.mock factories run at eval time,
// but the Document function body runs at render time when useEffectRef is set)
useEffectRef = React.useEffect

describe('PdfPreview', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockPdfConfig.suppressLoad = false
  })

  test('3.3-UNIT-003: PdfPreview renders document with page count', async () => {
    render(<PdfPreview filePath="/path/to/doc.pdf" />)

    // Wait for document to load (onLoadSuccess fires with numPages: 3)
    await waitFor(() => {
      expect(screen.getByTestId('pdf-document')).toBeInTheDocument()
    })

    // Page count indicator should show total pages
    await waitFor(() => {
      const pageCount = screen.getByTestId('page-count')
      expect(pageCount).toBeInTheDocument()
      expect(pageCount.textContent).toMatch(/3/)
    })

    // At least the first page should be rendered
    expect(screen.getByTestId('pdf-page-1')).toBeInTheDocument()
  })

  test('3.3-UNIT-004: PdfPreview converts file path to asset:// URL', async () => {
    render(<PdfPreview filePath="/Users/example/documents/report.pdf" />)

    await waitFor(() => {
      expect(screen.getByTestId('pdf-document')).toBeInTheDocument()
    })

    expect(mockConvertFileSrc).toHaveBeenCalledWith(
      '/Users/example/documents/report.pdf',
    )
  })

  test('3.3-UNIT-005: PdfPreview has zoom controls', async () => {
    render(<PdfPreview filePath="/path/doc.pdf" />)

    await waitFor(() => {
      expect(screen.getByTestId('pdf-document')).toBeInTheDocument()
    })

    // Zoom in (+), zoom out (-), and reset buttons should be present
    const zoomInButton = screen.getByRole('button', { name: /zoom in|\+/i })
    const zoomOutButton = screen.getByRole('button', { name: /zoom out|-/i })
    const resetButton = screen.getByRole('button', {
      name: /reset|100%|fit/i,
    })

    expect(zoomInButton).toBeInTheDocument()
    expect(zoomOutButton).toBeInTheDocument()
    expect(resetButton).toBeInTheDocument()
  })

  test('3.3-UNIT-006: PdfPreview zoom in increases scale', async () => {
    const user = userEvent.setup()
    render(<PdfPreview filePath="/path/doc.pdf" />)

    await waitFor(() => {
      expect(screen.getByTestId('pdf-document')).toBeInTheDocument()
    })

    // Get initial scale
    const pageBefore = screen.getByTestId('pdf-page-1')
    const initialScale = parseFloat(pageBefore.getAttribute('data-scale') || '1')

    // Click zoom in
    const zoomInButton = screen.getByRole('button', { name: /zoom in|\+/i })
    await user.click(zoomInButton)

    // Scale should have increased
    await waitFor(() => {
      const pageAfter = screen.getByTestId('pdf-page-1')
      const newScale = parseFloat(pageAfter.getAttribute('data-scale') || '1')
      expect(newScale).toBeGreaterThan(initialScale)
    })
  })

  test('3.3-UNIT-007: PdfPreview zoom out decreases scale', async () => {
    const user = userEvent.setup()
    render(<PdfPreview filePath="/path/doc.pdf" />)

    await waitFor(() => {
      expect(screen.getByTestId('pdf-document')).toBeInTheDocument()
    })

    const pageBefore = screen.getByTestId('pdf-page-1')
    const initialScale = parseFloat(pageBefore.getAttribute('data-scale') || '1')

    // Click zoom out
    const zoomOutButton = screen.getByRole('button', { name: /zoom out|-/i })
    await user.click(zoomOutButton)

    // Scale should have decreased
    await waitFor(() => {
      const pageAfter = screen.getByTestId('pdf-page-1')
      const newScale = parseFloat(pageAfter.getAttribute('data-scale') || '1')
      expect(newScale).toBeLessThan(initialScale)
    })
  })

  test('3.3-UNIT-008: PdfPreview zoom reset returns to default scale', async () => {
    const user = userEvent.setup()
    render(<PdfPreview filePath="/path/doc.pdf" />)

    await waitFor(() => {
      expect(screen.getByTestId('pdf-document')).toBeInTheDocument()
    })

    // Zoom in twice
    const zoomInButton = screen.getByRole('button', { name: /zoom in|\+/i })
    await user.click(zoomInButton)
    await user.click(zoomInButton)

    // Verify scale changed
    await waitFor(() => {
      const page = screen.getByTestId('pdf-page-1')
      const scale = parseFloat(page.getAttribute('data-scale') || '1')
      expect(scale).toBeGreaterThan(1.0)
    })

    // Click reset
    const resetButton = screen.getByRole('button', {
      name: /reset|100%|fit/i,
    })
    await user.click(resetButton)

    // Scale should return to 1.0
    await waitFor(() => {
      const page = screen.getByTestId('pdf-page-1')
      const scale = parseFloat(page.getAttribute('data-scale') || '1')
      expect(scale).toBe(1.0)
    })
  })

  test('3.3-UNIT-009: PdfPreview is scrollable for multi-page documents', async () => {
    render(<PdfPreview filePath="/path/doc.pdf" />)

    await waitFor(() => {
      expect(screen.getByTestId('pdf-document')).toBeInTheDocument()
    })

    // All 3 pages should be rendered
    expect(screen.getByTestId('pdf-page-1')).toBeInTheDocument()
    expect(screen.getByTestId('pdf-page-2')).toBeInTheDocument()
    expect(screen.getByTestId('pdf-page-3')).toBeInTheDocument()

    // Container should have vertical scroll
    const container =
      document.querySelector('[data-testid="pdf-container"]') ||
      screen.getByTestId('pdf-document').parentElement

    expect(container).not.toBeNull()
    const overflowY = getComputedStyle(container!).overflowY
    const hasScrollClass =
      container!.classList.contains('overflow-y-auto') ||
      container!.classList.contains('overflow-y-scroll')
    expect(overflowY === 'auto' || overflowY === 'scroll' || hasScrollClass).toBe(
      true,
    )
  })

  test('3.3-UNIT-010: PdfPreview shows loading state', async () => {
    // Suppress onLoadSuccess so the component stays in loading state
    mockPdfConfig.suppressLoad = true

    const { container } = render(<PdfPreview filePath="/path/doc.pdf" />)

    // Before onLoadSuccess, a loading indicator should be visible
    // We check immediately on first render tick
    const loadingIndicator =
      screen.queryByText(/loading/i) ||
      container.querySelector('[data-testid="pdf-loading"]') ||
      container.querySelector('.animate-pulse, .animate-spin')

    expect(loadingIndicator).not.toBeNull()
  })

  test('3.3-UNIT-011: PdfPreview shows error state for invalid/missing PDF', async () => {
    render(<PdfPreview filePath="/path/nonexistent.pdf" />)

    // Trigger the error callback
    await waitFor(() => {
      expect(screen.getByTestId('pdf-document')).toBeInTheDocument()
    })

    // Simulate load error via the stored callback
    act(() => {
      mockOnLoadError(new Error('Failed to load PDF'))
    })

    // Error message should be visible
    await waitFor(() => {
      expect(
        screen.getByText(/failed to load|error|could not open/i),
      ).toBeInTheDocument()
    })
  })

  test('3.3-UNIT-012: PdfPreview is read-only', async () => {
    render(<PdfPreview filePath="/path/doc.pdf" />)

    await waitFor(() => {
      expect(screen.getByTestId('pdf-document')).toBeInTheDocument()
    })

    // No contentEditable, textarea, input, or edit buttons
    const editableElements = document.querySelectorAll(
      '[contenteditable="true"]',
    )
    expect(editableElements.length).toBe(0)

    const textareas = document.querySelectorAll('textarea')
    const inputs = document.querySelectorAll('input')
    expect(textareas.length).toBe(0)
    expect(inputs.length).toBe(0)

    // No edit button
    expect(screen.queryByRole('button', { name: /edit/i })).toBeNull()
  })
})
