/**
 * ShikiCodeBlock Unit Tests
 * Phase 4a: Singleton Shiki highlighter + ShikiCodeBlock component
 *
 * Tests the shared ShikiCodeBlock component that uses a singleton
 * highlighter pattern via getSingletonHighlighter from shiki.
 */

import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, act } from '@testing-library/react'

// Mock shiki with vi.hoisted so variables are available inside hoisted vi.mock factory
const { mockCodeToHtml, mockHighlighter, mockGetSingletonHighlighter } = vi.hoisted(() => {
  const mockCodeToHtml = vi.fn(
    (code: string, _opts?: { lang?: string; theme?: string }) =>
      `<pre class="shiki github-dark"><code>${code}</code></pre>`,
  )
  const mockHighlighter = {
    codeToHtml: mockCodeToHtml,
    getLoadedLanguages: vi.fn(() => [
      'typescript', 'javascript', 'python', 'rust', 'bash',
      'json', 'yaml', 'go', 'css', 'html', 'sql', 'toml',
      'tsx', 'jsx', 'ruby', 'swift', 'java', 'c', 'cpp', 'xml',
    ]),
  }
  const mockGetSingletonHighlighter = vi.fn().mockResolvedValue(mockHighlighter)
  return { mockCodeToHtml, mockHighlighter, mockGetSingletonHighlighter }
})

vi.mock('shiki', () => ({
  getSingletonHighlighter: mockGetSingletonHighlighter,
  createHighlighter: vi.fn().mockResolvedValue(mockHighlighter),
}))

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), info: vi.fn(), debug: vi.fn(), warn: vi.fn() },
}))

import ShikiCodeBlock, { SHIKI_THEME } from '@/components/canvas/editors/ShikiCodeBlock'

describe('ShikiCodeBlock', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetSingletonHighlighter.mockResolvedValue(mockHighlighter)
  })

  test('renders code with syntax highlighting via Shiki', async () => {
    render(<ShikiCodeBlock code="const x = 1" language="typescript" />)

    await waitFor(() => {
      expect(screen.getByText('const x = 1')).toBeInTheDocument()
    })

    // Should have called getSingletonHighlighter (singleton pattern)
    expect(mockGetSingletonHighlighter).toHaveBeenCalled()

    // Should have called codeToHtml with the code
    expect(mockCodeToHtml).toHaveBeenCalledWith(
      'const x = 1',
      expect.objectContaining({
        lang: 'typescript',
        theme: SHIKI_THEME,
      }),
    )
  })

  test('renders plain <pre><code> as fallback while loading', () => {
    // Make highlighter never resolve
    mockGetSingletonHighlighter.mockReturnValue(new Promise(() => {}))

    render(<ShikiCodeBlock code="loading test" language="python" />)

    // Should show plain code as fallback
    const pre = document.querySelector('pre')
    expect(pre).not.toBeNull()
    expect(screen.getByText('loading test')).toBeInTheDocument()
  })

  test('renders plain <pre><code> fallback on Shiki error', async () => {
    mockGetSingletonHighlighter.mockRejectedValue(new Error('WASM load failed'))

    render(<ShikiCodeBlock code="fallback test" language="typescript" />)

    await waitFor(() => {
      expect(screen.getByText('fallback test')).toBeInTheDocument()
    })

    // Should still have a <pre> element with the code
    const pre = document.querySelector('pre')
    expect(pre).not.toBeNull()
    // Should NOT have shiki-generated HTML
    expect(pre!.querySelector('.shiki')).toBeNull()
  })

  test('uses the shared SHIKI_THEME by default', async () => {
    render(<ShikiCodeBlock code="themed" language="rust" />)

    await waitFor(() => {
      expect(mockCodeToHtml).toHaveBeenCalled()
    })

    expect(mockCodeToHtml).toHaveBeenCalledWith(
      'themed',
      expect.objectContaining({ theme: SHIKI_THEME }),
    )
  })

  test('falls back to "text" for unknown languages', async () => {
    mockHighlighter.getLoadedLanguages.mockReturnValue(['typescript', 'python'])

    render(<ShikiCodeBlock code="unknown lang" language="brainfuck" />)

    await waitFor(() => {
      expect(mockCodeToHtml).toHaveBeenCalled()
    })

    expect(mockCodeToHtml).toHaveBeenCalledWith(
      'unknown lang',
      expect.objectContaining({ lang: 'text' }),
    )
  })

  test('works without language prop (defaults gracefully)', async () => {
    render(<ShikiCodeBlock code="no lang" />)

    await waitFor(() => {
      expect(mockCodeToHtml).toHaveBeenCalled()
    })

    // Should use 'text' when no language specified
    expect(mockCodeToHtml).toHaveBeenCalledWith(
      'no lang',
      expect.objectContaining({ lang: 'text' }),
    )
  })

  test('accepts and applies className prop', async () => {
    const { container } = render(
      <ShikiCodeBlock code="styled" language="typescript" className="custom-class" />,
    )

    await waitFor(() => {
      expect(screen.getByText('styled')).toBeInTheDocument()
    })

    // The wrapper element should have the custom class
    const wrapper = container.firstElementChild
    expect(wrapper?.classList.contains('custom-class')).toBe(true)
  })

  test('uses singleton pattern - getSingletonHighlighter not createHighlighter', async () => {
    render(<ShikiCodeBlock code="singleton" language="typescript" />)

    await waitFor(() => {
      expect(mockGetSingletonHighlighter).toHaveBeenCalled()
    })

    // Verify getSingletonHighlighter was called with theme + lang config
    expect(mockGetSingletonHighlighter).toHaveBeenCalledWith(
      expect.objectContaining({
        themes: expect.arrayContaining([SHIKI_THEME]),
        langs: expect.arrayContaining(['typescript', 'python', 'rust']),
      }),
    )
  })

  test('does not use raw Tailwind color classes (design token compliance)', async () => {
    const { container } = render(
      <ShikiCodeBlock code="token check" language="typescript" />,
    )

    await waitFor(() => {
      expect(screen.getByText('token check')).toBeInTheDocument()
    })

    // Collect all class names
    const allElements = container.querySelectorAll('*')
    const allClasses: string[] = []
    allElements.forEach((el) => {
      if (el.className && typeof el.className === 'string') {
        allClasses.push(el.className)
      }
    })
    const classStr = allClasses.join(' ')

    // No raw gray, red, blue colors
    expect(classStr).not.toMatch(/text-gray-\d/)
    expect(classStr).not.toMatch(/bg-gray-\d/)
    expect(classStr).not.toMatch(/text-red-\d/)
    expect(classStr).not.toMatch(/bg-blue-\d/)
  })
})
