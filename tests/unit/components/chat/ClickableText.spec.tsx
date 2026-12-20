/**
 * ClickableText Component Tests
 *
 * Tests the custom <p> renderer for react-markdown that detects file paths
 * in plain text and makes them clickable. When paragraph text contains a
 * detected file path, it renders clickable <span> elements for each path.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ClickableText } from '@/components/chat/ClickableText'
import { useCanvasStore } from '@/stores/canvasStore'
import { getCanvasModeForFile } from '@/lib/canvas'
import { resolveFilePath } from '@/lib/chat/resolve-file-path'

// --- Mocks ---

vi.mock('@/stores/canvasStore', () => ({
  useCanvasStore: vi.fn(),
}))

vi.mock('@/lib/canvas', () => ({
  getCanvasModeForFile: vi.fn(),
}))

vi.mock('@/lib/chat/resolve-file-path', () => ({
  resolveFilePath: vi.fn((path: string, projectDir: string | null) => {
    if (path.startsWith('~/')) return `/Users/test/${path.slice(2)}`
    if (path.startsWith('/')) return path
    if (projectDir) {
      const rel = path.startsWith('./') ? path.slice(2) : path
      return `${projectDir}/${rel}`
    }
    return path
  }),
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  },
}))

describe('ClickableText', () => {
  let mockOpenFile: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.clearAllMocks()

    mockOpenFile = vi.fn()
    vi.mocked(useCanvasStore).mockImplementation((selector: any) =>
      selector({ openFile: mockOpenFile })
    )

    vi.mocked(getCanvasModeForFile).mockReturnValue('code')
  })

  describe('renders plain paragraphs unchanged', () => {
    it('renders text without paths as a plain paragraph', () => {
      render(<ClickableText>This is a normal paragraph with no paths.</ClickableText>)

      const paragraph = screen.getByText('This is a normal paragraph with no paths.')
      expect(paragraph.tagName).toBe('P')
    })

    it('renders empty children', () => {
      const { container } = render(<ClickableText>{''}</ClickableText>)
      expect(container.querySelector('p')).toBeInTheDocument()
    })
  })

  describe('detects single path in text', () => {
    it('makes a file path in paragraph text clickable', () => {
      render(
        <ClickableText projectDir="/Users/test/project">
          Check src/hooks/useParaSync.ts for details
        </ClickableText>
      )

      const clickable = screen.getByRole('button')
      expect(clickable.tagName).toBe('SPAN')
      expect(clickable.textContent).toBe('src/hooks/useParaSync.ts')
    })

    it('preserves surrounding text as plain text nodes', () => {
      const { container } = render(
        <ClickableText projectDir="/Users/test/project">
          Check src/hooks/useParaSync.ts for details
        </ClickableText>
      )

      const p = container.querySelector('p')!
      // The paragraph should contain the full text
      expect(p.textContent).toContain('Check')
      expect(p.textContent).toContain('for details')
      expect(p.textContent).toContain('src/hooks/useParaSync.ts')
    })
  })

  describe('detects multiple paths in one paragraph', () => {
    it('makes both paths clickable', () => {
      render(
        <ClickableText projectDir="/Users/test/project">
          Compare src/lib/foo.ts and src/lib/bar.ts for changes
        </ClickableText>
      )

      const buttons = screen.getAllByRole('button')
      expect(buttons).toHaveLength(2)
      expect(buttons[0].textContent).toBe('src/lib/foo.ts')
      expect(buttons[1].textContent).toBe('src/lib/bar.ts')
    })
  })

  describe('path at start/end of text', () => {
    it('detects path at the start of text', () => {
      render(
        <ClickableText projectDir="/Users/test/project">
          src/lib/utils.ts contains the utility functions
        </ClickableText>
      )

      const clickable = screen.getByRole('button')
      expect(clickable.textContent).toBe('src/lib/utils.ts')
    })

    it('detects path at the end of text', () => {
      render(
        <ClickableText projectDir="/Users/test/project">
          The main entry point is src/app/page.tsx
        </ClickableText>
      )

      const clickable = screen.getByRole('button')
      expect(clickable.textContent).toBe('src/app/page.tsx')
    })
  })

  describe('no false positives', () => {
    it('does not detect "console.log works great" as a path', () => {
      render(<ClickableText>console.log works great for debugging</ClickableText>)

      expect(screen.queryByRole('button')).not.toBeInTheDocument()
    })

    it('does not detect version numbers like v1.2.3', () => {
      render(<ClickableText>Upgrade to version v1.2.3 for the fix</ClickableText>)

      expect(screen.queryByRole('button')).not.toBeInTheDocument()
    })

    it('does not detect method chains like object.method.call', () => {
      render(<ClickableText>Use object.method.call to invoke it</ClickableText>)

      expect(screen.queryByRole('button')).not.toBeInTheDocument()
    })
  })

  describe('URLs are not matched', () => {
    it('does not make https URLs clickable', () => {
      render(<ClickableText>Visit https://example.com/foo/bar.ts for docs</ClickableText>)

      expect(screen.queryByRole('button')).not.toBeInTheDocument()
    })

    it('does not make http URLs clickable', () => {
      render(<ClickableText>See http://localhost:3000/api/data.json for the API</ClickableText>)

      expect(screen.queryByRole('button')).not.toBeInTheDocument()
    })
  })

  describe('clicking opens file', () => {
    it('calls openFile with resolved path and correct mode', async () => {
      const user = userEvent.setup()
      vi.mocked(getCanvasModeForFile).mockReturnValue('code')

      render(
        <ClickableText projectDir="/Users/test/project">
          Check src/hooks/useParaSync.ts for details
        </ClickableText>
      )

      await user.click(screen.getByRole('button'))

      expect(resolveFilePath).toHaveBeenCalledWith('src/hooks/useParaSync.ts', '/Users/test/project')
      expect(getCanvasModeForFile).toHaveBeenCalledWith('useParaSync.ts')
      expect(mockOpenFile).toHaveBeenCalledWith('/Users/test/project/src/hooks/useParaSync.ts', 'code')
    })

    it('does not call openFile when mode is null (binary file)', async () => {
      const user = userEvent.setup()
      vi.mocked(getCanvasModeForFile).mockReturnValue(null)

      render(
        <ClickableText projectDir="/Users/test/project">
          See src/assets/image.exe for the binary
        </ClickableText>
      )

      // Path still detected as clickable (has extension + directory separator)
      const button = screen.queryByRole('button')
      if (button) {
        await user.click(button)
        expect(mockOpenFile).not.toHaveBeenCalled()
      }
    })

    it('resolves tilde paths correctly', async () => {
      const user = userEvent.setup()
      vi.mocked(getCanvasModeForFile).mockReturnValue('document')

      render(
        <ClickableText>
          Edit the file ~/Orion/notes/readme.md please
        </ClickableText>
      )

      await user.click(screen.getByRole('button'))

      expect(resolveFilePath).toHaveBeenCalledWith('~/Orion/notes/readme.md', null)
      expect(mockOpenFile).toHaveBeenCalledWith('/Users/test/Orion/notes/readme.md', 'document')
    })
  })

  describe('non-string children pass through', () => {
    it('renders React element children unchanged', () => {
      render(
        <ClickableText>
          <strong>Bold text</strong>
        </ClickableText>
      )

      expect(screen.getByText('Bold text')).toBeInTheDocument()
      expect(screen.queryByRole('button')).not.toBeInTheDocument()
    })

    it('handles mixed string and element children', () => {
      render(
        <ClickableText>
          {'Some text '}
          <em>emphasized</em>
        </ClickableText>
      )

      const em = screen.getByText('emphasized')
      expect(em.tagName).toBe('EM')
      // No file paths in the string, so no buttons
      expect(screen.queryByRole('button')).not.toBeInTheDocument()
    })
  })

  describe('keyboard accessibility', () => {
    it('Enter key triggers click handler', async () => {
      const user = userEvent.setup()
      vi.mocked(getCanvasModeForFile).mockReturnValue('code')

      render(
        <ClickableText projectDir="/Users/test/project">
          Check src/hooks/useParaSync.ts for details
        </ClickableText>
      )

      const button = screen.getByRole('button')
      button.focus()
      await user.keyboard('{Enter}')

      expect(mockOpenFile).toHaveBeenCalledWith('/Users/test/project/src/hooks/useParaSync.ts', 'code')
    })

    it('has correct title attribute', () => {
      render(
        <ClickableText projectDir="/Users/test/project">
          Check src/hooks/useParaSync.ts for details
        </ClickableText>
      )

      const button = screen.getByRole('button')
      expect(button).toHaveAttribute('title', 'Open src/hooks/useParaSync.ts in canvas')
      expect(button).toHaveAttribute('tabindex', '0')
    })
  })

  describe('absolute paths in text', () => {
    it('detects absolute path with known extension', () => {
      render(
        <ClickableText>
          The script is at /usr/local/bin/deploy.sh and needs updating
        </ClickableText>
      )

      const clickable = screen.getByRole('button')
      expect(clickable.textContent).toBe('/usr/local/bin/deploy.sh')
    })
  })
})
