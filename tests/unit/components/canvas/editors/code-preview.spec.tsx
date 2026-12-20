/**
 * CodePreview Unit Tests
 * Story 3.1: Code Preview with Syntax Highlighting
 *
 * Tests for the read-only code preview component using Shiki.
 * RED phase: Components do NOT exist yet — all tests should fail.
 */

import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'

// Mock shiki — use vi.hoisted so variables are available inside hoisted vi.mock factory
const { mockCodeToHtml, mockHighlighter } = vi.hoisted(() => {
  const mockCodeToHtml = vi.fn(
    (code: string, opts?: { lang?: string; theme?: string }) =>
      `<pre class="shiki"><code>${code}</code></pre>`,
  )
  const mockHighlighter = {
    codeToHtml: mockCodeToHtml,
    getLoadedLanguages: vi.fn(() => [
      'typescript',
      'python',
      'rust',
      'javascript',
      'bash',
    ]),
  }
  return { mockCodeToHtml, mockHighlighter }
})

vi.mock('@/components/canvas/editors/ShikiCodeBlock', () => ({
  getShikiHighlighter: vi.fn().mockResolvedValue(mockHighlighter),
  // CodePreview imports the shared theme constants from this module — provide
  // mock values so the component passes a defined theme (asserted below).
  SHIKI_THEME: 'mock-dark-theme',
  SHIKI_COLOR_REPLACEMENTS: {},
  default: vi.fn(() => null),
}))

// Mock logger
vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), info: vi.fn(), debug: vi.fn(), warn: vi.fn() },
}))

import { getShikiHighlighter, SHIKI_THEME } from '@/components/canvas/editors/ShikiCodeBlock'
import CodePreview from '@/components/canvas/editors/CodePreview'

describe('CodePreview', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    // Re-setup the default resolved highlighter
    vi.mocked(getShikiHighlighter).mockResolvedValue(mockHighlighter as any)
  })

  test('3.1-UNIT-006: CodePreview renders code content with syntax highlighting', async () => {
    render(<CodePreview content="const x = 1" language="typescript" />)

    await waitFor(() => {
      expect(screen.getByText(/const x = 1/)).toBeInTheDocument()
    })

    // A <pre> element should exist (shiki wraps in pre)
    const preElement = document.querySelector('pre')
    expect(preElement).not.toBeNull()
  })

  test('3.1-UNIT-007: CodePreview shows line numbers', async () => {
    const multiLineCode = 'line one\nline two\nline three'
    render(<CodePreview content={multiLineCode} language="typescript" />)

    await waitFor(() => {
      expect(screen.getByText(/line one/)).toBeInTheDocument()
    })

    // Line numbers 1, 2, 3 should be visible
    // Implementation may use data-line attributes, dedicated elements, or text content
    expect(screen.getByText('1')).toBeInTheDocument()
    expect(screen.getByText('2')).toBeInTheDocument()
    expect(screen.getByText('3')).toBeInTheDocument()
  })

  test('3.1-UNIT-008: CodePreview is read-only (no contentEditable)', async () => {
    render(<CodePreview content="hello" language="typescript" />)

    await waitFor(() => {
      expect(screen.getByText(/hello/)).toBeInTheDocument()
    })

    // No contentEditable elements
    const editableElements = document.querySelectorAll('[contenteditable="true"]')
    expect(editableElements.length).toBe(0)

    // No textarea or input elements inside the component
    const textareas = document.querySelectorAll('textarea')
    const inputs = document.querySelectorAll('input')
    expect(textareas.length).toBe(0)
    expect(inputs.length).toBe(0)
  })

  test('3.1-UNIT-009: CodePreview uses dark theme matching Orion tokens', async () => {
    render(<CodePreview content="code" language="typescript" />)

    await waitFor(() => {
      // Shiki's createHighlighter should have been called with a dark theme
      expect(getShikiHighlighter).toHaveBeenCalled()
    })

    // The codeToHtml call should request the shared dark theme
    expect(mockCodeToHtml).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        theme: SHIKI_THEME,
      }),
    )
  })

  test('3.1-UNIT-010: CodePreview shows loading state during Shiki initialization', async () => {
    // Make createHighlighter return a never-resolving promise
    vi.mocked(getShikiHighlighter).mockReturnValue(new Promise(() => {}))

    render(<CodePreview content="code" language="typescript" />)

    // A loading indicator should be visible while Shiki initializes
    expect(screen.getByText(/loading/i)).toBeInTheDocument()
  })

  test('3.1-UNIT-011: CodePreview handles unknown language gracefully', async () => {
    render(
      <CodePreview content="test code" language="nonexistent-lang-xyz" />,
    )

    // Should not crash, and content should still be visible as plain text
    await waitFor(() => {
      expect(screen.getByText(/test code/)).toBeInTheDocument()
    })
  })

  test('3.1-UNIT-012: CodePreview maps file extension to Shiki language ID', () => {
    // This tests the extensionToShikiLang utility from file-router (already implemented).
    // It's a regression guard — should PASS even in RED phase.
    const { extensionToShikiLang } = require('@/lib/canvas/file-router')
    expect(extensionToShikiLang('rs')).toBe('rust')
    expect(extensionToShikiLang('py')).toBe('python')
    expect(extensionToShikiLang('ts')).toBe('typescript')
    expect(extensionToShikiLang('js')).toBe('javascript')
    expect(extensionToShikiLang('sh')).toBe('bash')
  })

  test('3.1-UNIT-013: CodePreview scrolls horizontally for long lines', async () => {
    const longLine = 'x'.repeat(250)
    render(<CodePreview content={longLine} language="typescript" />)

    await waitFor(() => {
      expect(screen.getByText(new RegExp(longLine.slice(0, 50)))).toBeInTheDocument()
    })

    // The code container should have horizontal scroll
    // Check for overflow-x: auto via Tailwind class or computed style
    const codeContainer = document.querySelector('[data-testid="code-preview"]') ||
      document.querySelector('.code-preview') ||
      document.querySelector('pre')?.parentElement

    expect(codeContainer).not.toBeNull()

    // Check for overflow-x-auto Tailwind class or inline style
    const hasOverflowClass = codeContainer!.classList.contains('overflow-auto')
    const hasOverflowStyle = getComputedStyle(codeContainer!).overflowX === 'auto'
    expect(hasOverflowClass || hasOverflowStyle).toBe(true)
  })
})
