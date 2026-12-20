/**
 * ClickableCode Component Tests
 *
 * Tests the custom <code> renderer for react-markdown that makes
 * file paths clickable. When inline code contains a detected file path,
 * it renders as a clickable element that opens the file in the canvas panel.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ClickableCode } from '@/components/chat/ClickableCode'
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

describe('ClickableCode', () => {
  let mockOpenFile: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.clearAllMocks()

    mockOpenFile = vi.fn()
    vi.mocked(useCanvasStore).mockImplementation((selector: any) =>
      selector({ openFile: mockOpenFile })
    )

    vi.mocked(getCanvasModeForFile).mockReturnValue('document')
  })

  describe('clickable file paths', () => {
    it('renders file path as clickable with role="button"', () => {
      render(<ClickableCode>/Users/example/Orion/notes.md</ClickableCode>)

      const code = screen.getByRole('button')
      expect(code.tagName).toBe('CODE')
      expect(code).toHaveAttribute('tabindex', '0')
      expect(code).toHaveAttribute('title', 'Open /Users/example/Orion/notes.md in canvas')
    })

    it('click calls openFile with correct path and mode', async () => {
      const user = userEvent.setup()

      render(<ClickableCode>/Users/example/Orion/notes.md</ClickableCode>)

      await user.click(screen.getByRole('button'))

      expect(resolveFilePath).toHaveBeenCalledWith('/Users/example/Orion/notes.md', null)
      expect(getCanvasModeForFile).toHaveBeenCalledWith('notes.md')
      expect(mockOpenFile).toHaveBeenCalledWith('/Users/example/Orion/notes.md', 'document')
    })

    it('Enter key triggers open (keyboard accessibility)', async () => {
      const user = userEvent.setup()
      vi.mocked(getCanvasModeForFile).mockReturnValue('code')

      render(<ClickableCode>/path/to/file.ts</ClickableCode>)

      const button = screen.getByRole('button')
      button.focus()
      await user.keyboard('{Enter}')

      expect(mockOpenFile).toHaveBeenCalledWith('/path/to/file.ts', 'code')
    })

    it('tilde paths get resolved before openFile call', async () => {
      const user = userEvent.setup()

      render(<ClickableCode>~/foo.md</ClickableCode>)

      await user.click(screen.getByRole('button'))

      expect(resolveFilePath).toHaveBeenCalledWith('~/foo.md', null)
      expect(mockOpenFile).toHaveBeenCalledWith('/Users/test/foo.md', 'document')
    })

    it('tilde paths resolve correctly via path service', async () => {
      const user = userEvent.setup()

      render(<ClickableCode>~/docs/readme.md</ClickableCode>)

      await user.click(screen.getByRole('button'))

      expect(resolveFilePath).toHaveBeenCalledWith('~/docs/readme.md', null)
      expect(mockOpenFile).toHaveBeenCalledWith('/Users/test/docs/readme.md', 'document')
    })
  })

  describe('non-clickable code', () => {
    it('renders non-file-path inline code without role="button"', () => {
      render(<ClickableCode>npm install</ClickableCode>)

      const code = screen.getByText('npm install')
      expect(code.tagName).toBe('CODE')
      expect(code).not.toHaveAttribute('role', 'button')
      expect(code).not.toHaveAttribute('tabindex')
    })

    it('passes through fenced code blocks (with className) unchanged', () => {
      render(
        <ClickableCode className="language-ts">
          const x = 1;
        </ClickableCode>
      )

      const code = screen.getByText('const x = 1;')
      expect(code.tagName).toBe('CODE')
      expect(code).not.toHaveAttribute('role', 'button')
      expect(code).toHaveClass('language-ts')
    })
  })

  describe('null mode (binary files)', () => {
    it('does NOT call openFile when getCanvasModeForFile returns null', async () => {
      const user = userEvent.setup()
      vi.mocked(getCanvasModeForFile).mockReturnValue(null)

      render(<ClickableCode>/path/to/binary.exe</ClickableCode>)

      await user.click(screen.getByRole('button'))

      expect(mockOpenFile).not.toHaveBeenCalled()
    })
  })

  describe('relative path resolution (NEW)', () => {
    it('resolves relative path against projectDir', async () => {
      const user = userEvent.setup()
      vi.mocked(getCanvasModeForFile).mockReturnValue('code')

      render(<ClickableCode projectDir="/Users/test/Orion/projects/myproj">src/hooks/useParaSync.ts</ClickableCode>)

      await user.click(screen.getByRole('button'))

      expect(resolveFilePath).toHaveBeenCalledWith('src/hooks/useParaSync.ts', '/Users/test/Orion/projects/myproj')
      expect(mockOpenFile).toHaveBeenCalledWith('/Users/test/Orion/projects/myproj/src/hooks/useParaSync.ts', 'code')
    })

    it('passes null projectDir when not provided', async () => {
      const user = userEvent.setup()
      vi.mocked(getCanvasModeForFile).mockReturnValue('code')

      render(<ClickableCode>src/foo.ts</ClickableCode>)

      await user.click(screen.getByRole('button'))

      expect(resolveFilePath).toHaveBeenCalledWith('src/foo.ts', null)
      // Without projectDir, relative path passes through unchanged
      expect(mockOpenFile).toHaveBeenCalledWith('src/foo.ts', 'code')
    })
  })

  describe('children handling', () => {
    it('handles array children with single string element', () => {
      render(<ClickableCode>{['/tmp/file.md']}</ClickableCode>)

      const code = screen.getByRole('button')
      expect(code).toBeInTheDocument()
    })

    it('renders as non-clickable when children is non-string (e.g., JSX)', () => {
      render(
        <ClickableCode>
          <span>not a string</span>
        </ClickableCode>
      )

      const code = screen.getByText('not a string')
      // Parent <code> should NOT have role="button" since text extraction fails
      expect(code.closest('code')).not.toHaveAttribute('role', 'button')
    })
  })
})
