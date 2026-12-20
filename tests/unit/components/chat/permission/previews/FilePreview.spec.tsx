/**
 * FilePreview Component Tests
 * Phase 2: Preview Components for Permission UI
 * Epic A2: Progressive Permission UI
 *
 * Test IDs: FILE-PREV-001 through FILE-PREV-018
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { FilePreview } from '@/components/chat/permission/previews/FilePreview'

describe('FilePreview Component', () => {
  describe('Layout', () => {
    it('FILE-PREV-001: renders file icon', () => {
      render(
        <FilePreview
          toolName="Read"
          filePath="/src/index.ts"
          input={{}}
        />
      )

      const icon = screen.getByTestId('file-icon')
      expect(icon).toBeInTheDocument()
    })

    it('FILE-PREV-002: shows file path', () => {
      render(
        <FilePreview
          toolName="Write"
          filePath="/src/components/Button.tsx"
          input={{ content: 'export default Button' }}
        />
      )

      expect(screen.getByText(/Button\.tsx/)).toBeInTheDocument()
    })

    it('FILE-PREV-003: shows file operation type label', () => {
      render(
        <FilePreview
          toolName="Write"
          filePath="/src/index.ts"
          input={{ content: 'console.log("test")' }}
        />
      )

      expect(screen.getByText('Write file')).toBeInTheDocument()
    })
  })

  describe('Operation Types', () => {
    it('FILE-PREV-004: shows "Read file" for Read tool', () => {
      render(
        <FilePreview
          toolName="Read"
          filePath="/src/config.ts"
          input={{}}
        />
      )

      expect(screen.getByText('Read file')).toBeInTheDocument()
    })

    it('FILE-PREV-005: shows "Write file" for Write tool', () => {
      render(
        <FilePreview
          toolName="Write"
          filePath="/src/new-file.ts"
          input={{ content: 'export const x = 1' }}
        />
      )

      expect(screen.getByText('Write file')).toBeInTheDocument()
    })

    it('FILE-PREV-006: shows "Edit file" for Edit tool', () => {
      render(
        <FilePreview
          toolName="Edit"
          filePath="/src/existing.ts"
          input={{ old_string: 'foo', new_string: 'bar' }}
        />
      )

      expect(screen.getByText('Edit file')).toBeInTheDocument()
    })
  })

  describe('Edit Preview', () => {
    it('FILE-PREV-007: shows old_string for Edit operations with removal styling', () => {
      render(
        <FilePreview
          toolName="Edit"
          filePath="/src/file.ts"
          input={{ old_string: 'const x = 1', new_string: 'const x = 2' }}
        />
      )

      const oldString = screen.getByTestId('edit-old-string')
      expect(oldString).toBeInTheDocument()
      expect(oldString).toHaveTextContent('const x = 1')
      // Should have strikethrough or removal styling
      expect(oldString).toHaveClass('line-through', 'text-orion-error')
    })

    it('FILE-PREV-008: shows new_string for Edit operations with addition styling', () => {
      render(
        <FilePreview
          toolName="Edit"
          filePath="/src/file.ts"
          input={{ old_string: 'foo', new_string: 'bar' }}
        />
      )

      const newString = screen.getByTestId('edit-new-string')
      expect(newString).toBeInTheDocument()
      expect(newString).toHaveTextContent('bar')
      // Should have addition styling
      expect(newString).toHaveClass('text-orion-success')
    })

    it('FILE-PREV-009: shows diff-like preview (old -> new)', () => {
      render(
        <FilePreview
          toolName="Edit"
          filePath="/src/file.ts"
          input={{ old_string: 'original', new_string: 'replacement' }}
        />
      )

      const diffPreview = screen.getByTestId('edit-diff-preview')
      expect(diffPreview).toBeInTheDocument()
      // Should show both old and new in diff format
      expect(diffPreview).toHaveTextContent('original')
      expect(diffPreview).toHaveTextContent('replacement')
    })

    it('FILE-PREV-010: truncates long old/new strings with indicator', () => {
      const longOldString = 'a'.repeat(500)
      const longNewString = 'b'.repeat(500)
      render(
        <FilePreview
          toolName="Edit"
          filePath="/src/file.ts"
          input={{ old_string: longOldString, new_string: longNewString }}
        />
      )

      const oldString = screen.getByTestId('edit-old-string')
      const newString = screen.getByTestId('edit-new-string')
      // Should be truncated with ellipsis or indicator
      expect(oldString.textContent?.length).toBeLessThan(500)
      expect(newString.textContent?.length).toBeLessThan(500)
      expect(screen.getByText(/more chars/i)).toBeInTheDocument()
    })
  })

  describe('Write Preview', () => {
    it('FILE-PREV-011: shows content preview for Write operations', () => {
      render(
        <FilePreview
          toolName="Write"
          filePath="/src/new-file.ts"
          input={{ content: 'export const config = {}' }}
        />
      )

      const contentPreview = screen.getByTestId('write-content-preview')
      expect(contentPreview).toBeInTheDocument()
      expect(contentPreview).toHaveTextContent('export const config = {}')
    })

    it('FILE-PREV-012: truncates long content with indicator', () => {
      const longContent = 'a'.repeat(600)
      render(
        <FilePreview
          toolName="Write"
          filePath="/src/large-file.ts"
          input={{ content: longContent }}
        />
      )

      const contentPreview = screen.getByTestId('write-content-preview')
      expect(contentPreview.textContent?.length).toBeLessThan(600)
      expect(screen.getByText(/more chars/i)).toBeInTheDocument()
    })

    it('FILE-PREV-013: shows line count for long content', () => {
      const multilineContent = Array(50).fill('const x = 1;').join('\n')
      render(
        <FilePreview
          toolName="Write"
          filePath="/src/long-file.ts"
          input={{ content: multilineContent }}
        />
      )

      expect(screen.getByText(/~50 lines/i)).toBeInTheDocument()
    })
  })

  describe('Path Styling', () => {
    it('FILE-PREV-014: highlights filename in path (visually distinct)', () => {
      render(
        <FilePreview
          toolName="Read"
          filePath="/src/components/Button.tsx"
          input={{}}
        />
      )

      const filename = screen.getByTestId('file-name')
      expect(filename).toHaveTextContent('Button.tsx')
      // Filename should be bold or different color
      expect(filename).toHaveClass('font-semibold')
    })

    it('FILE-PREV-015: shows directory path in muted color', () => {
      render(
        <FilePreview
          toolName="Read"
          filePath="/src/components/Button.tsx"
          input={{}}
        />
      )

      const directory = screen.getByTestId('file-directory')
      expect(directory).toHaveTextContent('/src/components/')
      expect(directory).toHaveClass('text-orion-fg-muted')
    })

    it('FILE-PREV-016: truncates long paths from left with ellipsis', () => {
      const deepPath = '/very/deep/nested/path/structure/that/is/really/long/file.tsx'
      render(
        <FilePreview
          toolName="Read"
          filePath={deepPath}
          input={{}}
        />
      )

      const pathElement = screen.getByTestId('file-path-display')
      // Should show truncated path like ".../really/long/file.tsx"
      expect(pathElement).toHaveTextContent('...')
      expect(pathElement).toHaveTextContent('file.tsx')
    })
  })

  describe('Danger Indication', () => {
    it('FILE-PREV-017: shows warning for sensitive file paths like .env', () => {
      render(
        <FilePreview
          toolName="Write"
          filePath=".env"
          input={{ content: 'API_KEY=secret' }}
          isDangerous={true}
        />
      )

      const warning = screen.getByTestId('sensitive-file-warning')
      expect(warning).toBeInTheDocument()
    })

    it('FILE-PREV-018: uses danger styling for sensitive files like /etc/passwd', () => {
      render(
        <FilePreview
          toolName="Read"
          filePath="/etc/passwd"
          input={{}}
          isDangerous={true}
        />
      )

      const iconContainer = screen.getByTestId('icon-container')
      expect(iconContainer).toHaveClass('bg-orion-error/10')

      const icon = screen.getByTestId('file-icon')
      expect(icon).toHaveClass('text-orion-error')
    })
  })
})
