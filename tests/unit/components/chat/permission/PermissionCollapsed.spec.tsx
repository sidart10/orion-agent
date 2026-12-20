/**
 * PermissionCollapsed Component Tests
 *
 * Collapsed view of the permission block (single-line summary).
 * Test IDs: PERM-COLL-001 through PERM-COLL-015
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { PermissionCollapsed } from '@/components/chat/permission'
import {
  createMockPermissionRequest,
  createHighDangerRequest,
  createLowDangerRequest,
} from '../../../../utils/permission-mocks'

describe('PermissionCollapsed Component', () => {
  describe('Layout', () => {
    it('PERM-COLL-001: renders single-line 52px height', () => {
      const request = createMockPermissionRequest()
      render(
        <PermissionCollapsed
          request={request}

          onExpand={vi.fn()}
          onAllow={vi.fn()}
          onDeny={vi.fn()}
        />
      )

      const collapsed = screen.getByTestId('permission-collapsed')
      expect(collapsed).toHaveClass('h-[48px]')
    })

    it('PERM-COLL-002: displays tool name badge', () => {
      const request = createMockPermissionRequest({ toolName: 'Bash' })
      render(
        <PermissionCollapsed
          request={request}

          onExpand={vi.fn()}
          onAllow={vi.fn()}
          onDeny={vi.fn()}
        />
      )

      const badge = screen.getByTestId('permission-tool-badge')
      expect(badge).toHaveTextContent('Bash')
    })

    it('PERM-COLL-004: displays expand chevron pointing down', () => {
      const request = createMockPermissionRequest()
      render(
        <PermissionCollapsed
          request={request}

          onExpand={vi.fn()}
          onAllow={vi.fn()}
          onDeny={vi.fn()}
        />
      )

      const chevron = screen.getByTestId('permission-expand-chevron')
      expect(chevron).toBeInTheDocument()
      // Should have a down-pointing chevron icon (ChevronDown)
      expect(chevron.querySelector('svg')).toBeInTheDocument()
    })

    it('PERM-COLL-005: shows tool badge with tool name', () => {
      const request = createMockPermissionRequest()
      render(
        <PermissionCollapsed
          request={request}

          onExpand={vi.fn()}
          onAllow={vi.fn()}
          onDeny={vi.fn()}
        />
      )

      // Warm UI: shows tool badge instead of alarming "PERMISSION REQUIRED"
      expect(screen.getByTestId('permission-tool-badge')).toHaveTextContent(request.toolName)
    })

    it('PERM-COLL-005b: shows file path context for Read tool', () => {
      const request = createMockPermissionRequest({
        toolName: 'Read',
        input: { file_path: '/src/lib/config.ts' }
      })
      render(
        <PermissionCollapsed
          request={request}

          onExpand={vi.fn()}
          onAllow={vi.fn()}
          onDeny={vi.fn()}
        />
      )

      // Shows file path next to tool badge
      const context = screen.getByTestId('permission-tool-context')
      expect(context).toHaveTextContent('/src/lib/config.ts')
    })

    it('PERM-COLL-005c: shows command context for Bash tool', () => {
      const request = createMockPermissionRequest({
        toolName: 'Bash',
        input: { command: 'npm run build' }
      })
      render(
        <PermissionCollapsed
          request={request}

          onExpand={vi.fn()}
          onAllow={vi.fn()}
          onDeny={vi.fn()}
        />
      )

      // Shows command next to tool badge
      const context = screen.getByTestId('permission-tool-context')
      expect(context).toHaveTextContent('npm run build')
    })

    it('PERM-COLL-005d: truncates long commands', () => {
      const longCommand = 'npm run test:integration -- --coverage --reporter=verbose --timeout=30000'
      const request = createMockPermissionRequest({
        toolName: 'Bash',
        input: { command: longCommand }
      })
      render(
        <PermissionCollapsed
          request={request}

          onExpand={vi.fn()}
          onAllow={vi.fn()}
          onDeny={vi.fn()}
        />
      )

      // Truncates to 60 chars with ellipsis
      const context = screen.getByTestId('permission-tool-context')
      expect(context.textContent?.length).toBeLessThanOrEqual(60)
      expect(context).toHaveTextContent('...')
    })

    it('PERM-COLL-005e: shows pattern context for Grep tool', () => {
      const request = createMockPermissionRequest({
        toolName: 'Grep',
        input: { pattern: 'TODO|FIXME' }
      })
      render(
        <PermissionCollapsed
          request={request}

          onExpand={vi.fn()}
          onAllow={vi.fn()}
          onDeny={vi.fn()}
        />
      )

      // Shows pattern in quotes
      const context = screen.getByTestId('permission-tool-context')
      expect(context).toHaveTextContent('"TODO|FIXME"')
    })

    it('PERM-COLL-005f: no context shown when input is empty', () => {
      const request = createMockPermissionRequest({
        toolName: 'Read',
        input: {}
      })
      render(
        <PermissionCollapsed
          request={request}

          onExpand={vi.fn()}
          onAllow={vi.fn()}
          onDeny={vi.fn()}
        />
      )

      // No context element when no relevant input
      expect(screen.queryByTestId('permission-tool-context')).not.toBeInTheDocument()
    })

    it('PERM-COLL-005g: shows notebook path for NotebookEdit tool', () => {
      const request = createMockPermissionRequest({
        toolName: 'NotebookEdit',
        input: { notebook_path: '/notebooks/analysis.ipynb' }
      })
      render(
        <PermissionCollapsed
          request={request}

          onExpand={vi.fn()}
          onAllow={vi.fn()}
          onDeny={vi.fn()}
        />
      )

      const context = screen.getByTestId('permission-tool-context')
      expect(context).toHaveTextContent('/notebooks/analysis.ipynb')
    })

    it('PERM-COLL-005h: shows glob pattern for Glob tool', () => {
      const request = createMockPermissionRequest({
        toolName: 'Glob',
        input: { pattern: '**/*.tsx' }
      })
      render(
        <PermissionCollapsed
          request={request}

          onExpand={vi.fn()}
          onAllow={vi.fn()}
          onDeny={vi.fn()}
        />
      )

      const context = screen.getByTestId('permission-tool-context')
      expect(context).toHaveTextContent('**/*.tsx')
    })

    it('PERM-COLL-005i: shows URL for WebFetch tool', () => {
      const request = createMockPermissionRequest({
        toolName: 'WebFetch',
        input: { url: 'https://api.example.com/data' }
      })
      render(
        <PermissionCollapsed
          request={request}

          onExpand={vi.fn()}
          onAllow={vi.fn()}
          onDeny={vi.fn()}
        />
      )

      const context = screen.getByTestId('permission-tool-context')
      expect(context).toHaveTextContent('https://api.example.com/data')
    })

    it('PERM-COLL-005j: shows query for WebSearch tool', () => {
      const request = createMockPermissionRequest({
        toolName: 'WebSearch',
        input: { query: 'TypeScript best practices 2026' }
      })
      render(
        <PermissionCollapsed
          request={request}

          onExpand={vi.fn()}
          onAllow={vi.fn()}
          onDeny={vi.fn()}
        />
      )

      const context = screen.getByTestId('permission-tool-context')
      expect(context).toHaveTextContent('"TypeScript best practices 2026"')
    })

    it('PERM-COLL-005k: shows description for Task tool', () => {
      const request = createMockPermissionRequest({
        toolName: 'Task',
        input: { description: 'Explore codebase structure' }
      })
      render(
        <PermissionCollapsed
          request={request}

          onExpand={vi.fn()}
          onAllow={vi.fn()}
          onDeny={vi.fn()}
        />
      )

      const context = screen.getByTestId('permission-tool-context')
      expect(context).toHaveTextContent('Explore codebase structure')
    })

    it('PERM-COLL-005l: truncates long URLs', () => {
      const longUrl = 'https://api.example.com/v1/resources/very/long/path/to/specific/endpoint?query=params'
      const request = createMockPermissionRequest({
        toolName: 'WebFetch',
        input: { url: longUrl }
      })
      render(
        <PermissionCollapsed
          request={request}

          onExpand={vi.fn()}
          onAllow={vi.fn()}
          onDeny={vi.fn()}
        />
      )

      const context = screen.getByTestId('permission-tool-context')
      expect(context.textContent?.length).toBeLessThanOrEqual(60)
      expect(context).toHaveTextContent('...')
    })

    it('PERM-COLL-005m: shows Edit tool with diff preview', () => {
      const request = createMockPermissionRequest({
        toolName: 'Edit',
        input: {
          file_path: '/src/config.ts',
          old_string: 'const debug = false',
          new_string: 'const debug = true'
        }
      })
      render(
        <PermissionCollapsed
          request={request}

          onExpand={vi.fn()}
          onAllow={vi.fn()}
          onDeny={vi.fn()}
        />
      )

      // Shows file path with compact diff preview
      const context = screen.getByTestId('permission-tool-context')
      expect(context).toHaveTextContent('/src/config.ts')
      expect(context).toHaveTextContent('const debug = false')
      expect(context).toHaveTextContent('→')
      expect(context).toHaveTextContent('const debug = true')
    })

    it('PERM-COLL-005n: Edit diff preview truncates long strings', () => {
      const request = createMockPermissionRequest({
        toolName: 'Edit',
        input: {
          file_path: '/src/config.ts',
          old_string: 'export const veryLongVariableName = "some value"',
          new_string: 'export const anotherLongVariableName = "different"'
        }
      })
      render(
        <PermissionCollapsed
          request={request}

          onExpand={vi.fn()}
          onAllow={vi.fn()}
          onDeny={vi.fn()}
        />
      )

      // Each preview truncated to 20 chars
      const context = screen.getByTestId('permission-tool-context')
      expect(context).toHaveTextContent('export const very...')
      expect(context).toHaveTextContent('export const anot...')
    })

    it('PERM-COLL-005o: Edit shows only first line for multiline diffs', () => {
      const request = createMockPermissionRequest({
        toolName: 'Edit',
        input: {
          file_path: '/src/config.ts',
          old_string: 'line one\nline two\nline three',
          new_string: 'new line one\nnew line two'
        }
      })
      render(
        <PermissionCollapsed
          request={request}

          onExpand={vi.fn()}
          onAllow={vi.fn()}
          onDeny={vi.fn()}
        />
      )

      // Only first line of each shown
      const context = screen.getByTestId('permission-tool-context')
      expect(context).toHaveTextContent('line one')
      expect(context).toHaveTextContent('new line one')
      expect(context).not.toHaveTextContent('line two')
    })

    it('PERM-COLL-005p: Edit falls back to file path if no old/new strings', () => {
      const request = createMockPermissionRequest({
        toolName: 'Edit',
        input: {
          file_path: '/src/config.ts'
        }
      })
      render(
        <PermissionCollapsed
          request={request}

          onExpand={vi.fn()}
          onAllow={vi.fn()}
          onDeny={vi.fn()}
        />
      )

      // Just shows file path without diff
      const context = screen.getByTestId('permission-tool-context')
      expect(context).toHaveTextContent('/src/config.ts')
      expect(context).not.toHaveTextContent('→')
    })

    it('PERM-COLL-005q: shows Write tool with content preview', () => {
      const request = createMockPermissionRequest({
        toolName: 'Write',
        input: {
          file_path: '/src/new-file.ts',
          content: 'export const API_KEY = "secret";\n\nexport function init() {\n  console.log("initialized");\n}'
        }
      })
      render(
        <PermissionCollapsed
          request={request}

          onExpand={vi.fn()}
          onAllow={vi.fn()}
          onDeny={vi.fn()}
        />
      )

      // Shows file path with first line preview and line count
      const context = screen.getByTestId('permission-tool-context')
      expect(context).toHaveTextContent('/src/new-file.ts')
      expect(context).toHaveTextContent('export const API_KEY')
      expect(context).toHaveTextContent('+4 lines')
    })

    it('PERM-COLL-005r: Write single-line content shows no line count', () => {
      const request = createMockPermissionRequest({
        toolName: 'Write',
        input: {
          file_path: '/src/version.ts',
          content: 'export const VERSION = "1.0.0";'
        }
      })
      render(
        <PermissionCollapsed
          request={request}

          onExpand={vi.fn()}
          onAllow={vi.fn()}
          onDeny={vi.fn()}
        />
      )

      // Single line - no "+N lines" suffix
      const context = screen.getByTestId('permission-tool-context')
      expect(context).toHaveTextContent('/src/version.ts')
      expect(context).toHaveTextContent('export const VERSION')
      expect(context).not.toHaveTextContent('lines')
    })

    it('PERM-COLL-005s: Write truncates long first line', () => {
      const request = createMockPermissionRequest({
        toolName: 'Write',
        input: {
          file_path: '/src/config.ts',
          content: 'export const VERY_LONG_CONFIGURATION_VARIABLE_NAME = "some-value";'
        }
      })
      render(
        <PermissionCollapsed
          request={request}

          onExpand={vi.fn()}
          onAllow={vi.fn()}
          onDeny={vi.fn()}
        />
      )

      // First line truncated to 25 chars
      const context = screen.getByTestId('permission-tool-context')
      expect(context).toHaveTextContent('export const VERY_LONG...')
    })

    it('PERM-COLL-005t: Write falls back to file path if no content', () => {
      const request = createMockPermissionRequest({
        toolName: 'Write',
        input: {
          file_path: '/src/empty.ts',
          content: ''
        }
      })
      render(
        <PermissionCollapsed
          request={request}

          onExpand={vi.fn()}
          onAllow={vi.fn()}
          onDeny={vi.fn()}
        />
      )

      // Just shows file path
      const context = screen.getByTestId('permission-tool-context')
      expect(context).toHaveTextContent('/src/empty.ts')
      expect(context.textContent).toBe('/src/empty.ts')
    })
  })

  describe('Interaction', () => {
    it('PERM-COLL-006: calls onExpand when clicked', async () => {
      const user = userEvent.setup()
      const onExpand = vi.fn()
      const request = createMockPermissionRequest()

      render(
        <PermissionCollapsed
          request={request}

          onExpand={onExpand}
          onAllow={vi.fn()}
          onDeny={vi.fn()}
        />
      )

      const collapsed = screen.getByTestId('permission-collapsed')
      await user.click(collapsed)

      expect(onExpand).toHaveBeenCalled()
    })

    it('PERM-COLL-007: calls onExpand on Enter key', async () => {
      const user = userEvent.setup()
      const onExpand = vi.fn()
      const request = createMockPermissionRequest()

      render(
        <PermissionCollapsed
          request={request}

          onExpand={onExpand}
          onAllow={vi.fn()}
          onDeny={vi.fn()}
        />
      )

      const collapsed = screen.getByTestId('permission-collapsed')
      collapsed.focus()
      await user.keyboard('{Enter}')

      expect(onExpand).toHaveBeenCalled()
    })

    it('PERM-COLL-008: has quick Allow button', () => {
      const request = createMockPermissionRequest()
      render(
        <PermissionCollapsed
          request={request}

          onExpand={vi.fn()}
          onAllow={vi.fn()}
          onDeny={vi.fn()}
        />
      )

      const allowButton = screen.getByTestId('permission-quick-allow')
      expect(allowButton).toBeInTheDocument()
    })

    it('PERM-COLL-009: has quick Deny button', () => {
      const request = createMockPermissionRequest()
      render(
        <PermissionCollapsed
          request={request}

          onExpand={vi.fn()}
          onAllow={vi.fn()}
          onDeny={vi.fn()}
        />
      )

      const denyButton = screen.getByTestId('permission-quick-deny')
      expect(denyButton).toBeInTheDocument()
    })

    it('PERM-COLL-010: quick Allow calls onAllow', async () => {
      const user = userEvent.setup()
      const onAllow = vi.fn()
      const request = createMockPermissionRequest()

      render(
        <PermissionCollapsed
          request={request}

          onExpand={vi.fn()}
          onAllow={onAllow}
          onDeny={vi.fn()}
        />
      )

      const allowButton = screen.getByTestId('permission-quick-allow')
      await user.click(allowButton)

      expect(onAllow).toHaveBeenCalled()
    })

    it('PERM-COLL-011: quick Deny calls onDeny', async () => {
      const user = userEvent.setup()
      const onDeny = vi.fn()
      const request = createMockPermissionRequest()

      render(
        <PermissionCollapsed
          request={request}

          onExpand={vi.fn()}
          onAllow={vi.fn()}
          onDeny={onDeny}
        />
      )

      const denyButton = screen.getByTestId('permission-quick-deny')
      await user.click(denyButton)

      expect(onDeny).toHaveBeenCalled()
    })
  })

  describe('Visual States', () => {
    it('PERM-COLL-012: shows warning icon for high danger', () => {
      const request = createHighDangerRequest()
      render(
        <PermissionCollapsed
          request={request}

          onExpand={vi.fn()}
          onAllow={vi.fn()}
          onDeny={vi.fn()}
        />
      )

      const warningIcon = screen.getByTestId('permission-danger-icon')
      expect(warningIcon).toBeInTheDocument()
      // Should be AlertTriangle or similar warning icon
    })

    it('PERM-COLL-013: shows shield icon for low danger', () => {
      const request = createLowDangerRequest()
      render(
        <PermissionCollapsed
          request={request}

          onExpand={vi.fn()}
          onAllow={vi.fn()}
          onDeny={vi.fn()}
        />
      )

      const shieldIcon = screen.getByTestId('permission-safe-icon')
      expect(shieldIcon).toBeInTheDocument()
      // Should be Shield or similar safe icon
    })

  })
})
