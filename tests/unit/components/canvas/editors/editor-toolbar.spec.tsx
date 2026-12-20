/**
 * EditorToolbar Unit Tests
 * Stories 1.2, 1.3, 1.5, 1.10: Toolbar expansion
 *
 * Tests for the Tiptap toolbar component — buttons, active states, disabled states.
 * Wave 3 RED tests: will fail until toolbar is expanded with new buttons.
 */

import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

// Mock @tiptap/react to prevent real useEditorState from calling editor.on().
// The mock calls the selector with the provided editor so existing test patterns work.
vi.mock('@tiptap/react', () => ({
  useEditorState: vi.fn((opts: { editor: unknown; selector: (snap: { editor: unknown }) => unknown }) => {
    return opts.selector({ editor: opts.editor })
  }),
}))

import { EditorToolbar } from '@/components/canvas/editors/EditorToolbar'
import type { Editor } from '@tiptap/react'

/** Create a mock editor with chainable command pattern */
function createMockEditor(overrides: Record<string, unknown> = {}): Editor {
  const runFn = vi.fn()
  const chainProxy = (): Record<string, unknown> => {
    const proxy: Record<string, unknown> = new Proxy(
      {},
      {
        get: (_target, prop) => {
          if (prop === 'run') return runFn
          return () => proxy // Every method returns the proxy (chainable)
        },
      }
    )
    return proxy
  }

  return {
    chain: () => chainProxy(),
    can: () => chainProxy(),
    isActive: vi.fn().mockReturnValue(false),
    getAttributes: vi.fn().mockReturnValue({}),
    state: { selection: { empty: false } },
    ...overrides,
  } as unknown as Editor
}

describe('EditorToolbar', () => {
  let mockEditor: Editor

  beforeEach(() => {
    vi.clearAllMocks()
    mockEditor = createMockEditor()
  })

  // ── Story 1.10: Core toolbar tests ────────────────────────────────────

  describe('Story 1.10: Toolbar Expansion', () => {
    test('1.10-UNIT-001: toolbar renders null when editor is null', () => {
      const { container } = render(<EditorToolbar editor={null} />)
      expect(container.innerHTML).toBe('')
    })

    test('1.10-UNIT-002: toolbar renders all original buttons (regression)', () => {
      render(<EditorToolbar editor={mockEditor} />)

      expect(screen.getByTitle('Undo (Cmd+Z)')).toBeInTheDocument()
      expect(screen.getByTitle('Redo (Cmd+Shift+Z)')).toBeInTheDocument()
      expect(screen.getByTitle('Bold (Cmd+B)')).toBeInTheDocument()
      expect(screen.getByTitle('Italic (Cmd+I)')).toBeInTheDocument()
      expect(screen.getByTitle('Strikethrough')).toBeInTheDocument()
      expect(screen.getByTitle('Inline Code')).toBeInTheDocument()
      expect(screen.getByTitle('Heading 1')).toBeInTheDocument()
      expect(screen.getByTitle('Heading 2')).toBeInTheDocument()
      expect(screen.getByTitle('Heading 3')).toBeInTheDocument()
      expect(screen.getByTitle('Bullet List')).toBeInTheDocument()
      expect(screen.getByTitle('Numbered List')).toBeInTheDocument()
      expect(screen.getByTitle('Quote')).toBeInTheDocument()
      expect(screen.getByTitle('Horizontal Rule')).toBeInTheDocument()
    })

    test('1.10-UNIT-003: toolbar renders Link button', () => {
      render(<EditorToolbar editor={mockEditor} />)

      // Look for a button with title containing "Link"
      const linkButton = screen.getByTitle(/link/i)
      expect(linkButton).toBeInTheDocument()
    })

    test('1.10-UNIT-004: toolbar renders Task List button', () => {
      render(<EditorToolbar editor={mockEditor} />)

      const taskButton = screen.getByTitle(/task/i)
      expect(taskButton).toBeInTheDocument()
    })

    test('1.10-UNIT-005: toolbar renders Table button', () => {
      render(<EditorToolbar editor={mockEditor} />)

      const tableButton = screen.getByTitle(/table/i)
      expect(tableButton).toBeInTheDocument()
    })

    test('1.10-UNIT-006: toolbar renders Image button', () => {
      render(<EditorToolbar editor={mockEditor} />)

      const imageButton = screen.getByTitle(/image/i)
      expect(imageButton).toBeInTheDocument()
    })

    test('1.10-UNIT-007: toolbar renders Clear Formatting button', () => {
      render(<EditorToolbar editor={mockEditor} />)

      const clearButton = screen.getByTitle(/clear/i)
      expect(clearButton).toBeInTheDocument()
    })

    test('1.10-UNIT-008: toolbar has dividers between button groups', () => {
      const { container } = render(<EditorToolbar editor={mockEditor} />)

      // ToolbarDivider renders div with w-px h-5
      const dividers = container.querySelectorAll('.w-px.h-5')
      // At least 5 dividers: Undo/Redo | Text | Headings | Lists | Blocks | New buttons
      expect(dividers.length).toBeGreaterThanOrEqual(5)
    })

    test('1.10-UNIT-009: bold button shows active state when bold is active', () => {
      const editor = createMockEditor({
        isActive: vi.fn((name: string) => name === 'bold'),
      })
      render(<EditorToolbar editor={editor} />)

      const boldButton = screen.getByTitle('Bold (Cmd+B)')
      expect(boldButton.className).toContain('bg-orion-gold/20')
      expect(boldButton.className).toContain('text-orion-gold')
    })

    test('1.10-UNIT-010: undo button is disabled when nothing to undo', () => {
      const canProxy = (): Record<string, unknown> => {
        const proxy: Record<string, unknown> = new Proxy(
          {},
          {
            get: (_target, prop) => {
              if (prop === 'undo') return () => false
              if (prop === 'redo') return () => true
              return () => proxy
            },
          }
        )
        return proxy
      }

      const editor = createMockEditor({
        can: () => canProxy(),
      })

      render(<EditorToolbar editor={editor} />)

      const undoButton = screen.getByTitle('Undo (Cmd+Z)')
      expect(undoButton).toBeDisabled()
      expect(undoButton.className).toContain('opacity-40')
    })

    test('1.10-UNIT-011: clear formatting button calls unsetAllMarks', () => {
      const runFn = vi.fn()
      const chainMethods: string[] = []

      const chainProxy = (): Record<string, unknown> => {
        const proxy: Record<string, unknown> = new Proxy(
          {},
          {
            get: (_target, prop) => {
              if (prop === 'run') return runFn
              chainMethods.push(String(prop))
              return () => proxy
            },
          }
        )
        return proxy
      }

      const editor = createMockEditor({
        chain: () => chainProxy(),
      })

      render(<EditorToolbar editor={editor} />)

      const clearButton = screen.getByTitle(/clear/i)
      fireEvent.click(clearButton)

      expect(chainMethods).toContain('unsetAllMarks')
    })

    test('1.10-UNIT-012: toolbar has correct ARIA role', () => {
      render(<EditorToolbar editor={mockEditor} />)

      const toolbar = screen.getByRole('toolbar')
      expect(toolbar).toBeInTheDocument()
      expect(toolbar).toHaveAttribute('aria-label', 'Text formatting')
    })
  })

  // ── Story 1.2: Link toolbar button ────────────────────────────────────

  describe('Story 1.2: Link toolbar button', () => {
    test('1.2-UNIT-004: toolbar renders a Link button', () => {
      render(<EditorToolbar editor={mockEditor} />)

      const linkButton = screen.getByTitle(/link/i)
      expect(linkButton).toBeInTheDocument()
    })

    test('1.2-UNIT-005: link button click fires editor command (unlink when active)', () => {
      const runFn = vi.fn()
      const chainProxy = (): Record<string, unknown> => {
        const proxy: Record<string, unknown> = new Proxy(
          {},
          {
            get: (_target, prop) => {
              if (prop === 'run') return runFn
              return () => proxy
            },
          }
        )
        return proxy
      }

      const editor = createMockEditor({
        chain: () => chainProxy(),
        // When link is already active, clicking toggles (removes) it
        isActive: vi.fn((name: string) => name === 'link'),
        getAttributes: vi.fn().mockReturnValue({ href: 'https://example.com' }),
      })

      render(<EditorToolbar editor={editor} />)

      const linkButton = screen.getByTitle(/link/i)
      fireEvent.click(linkButton)

      expect(runFn).toHaveBeenCalled()
    })
  })

  // ── Story 1.3: TaskList toolbar button ────────────────────────────────

  describe('Story 1.3: TaskList toolbar button', () => {
    test('1.3-UNIT-004: toolbar renders a Task List button', () => {
      render(<EditorToolbar editor={mockEditor} />)

      const taskButton = screen.getByTitle(/task/i)
      expect(taskButton).toBeInTheDocument()
    })

    test('1.3-UNIT-005: task list button calls toggleTaskList command', () => {
      const runFn = vi.fn()
      const chainMethods: string[] = []

      const chainProxy = (): Record<string, unknown> => {
        const proxy: Record<string, unknown> = new Proxy(
          {},
          {
            get: (_target, prop) => {
              if (prop === 'run') return runFn
              chainMethods.push(String(prop))
              return () => proxy
            },
          }
        )
        return proxy
      }

      const editor = createMockEditor({
        chain: () => chainProxy(),
      })

      render(<EditorToolbar editor={editor} />)

      const taskButton = screen.getByTitle(/task/i)
      fireEvent.click(taskButton)

      expect(chainMethods).toContain('toggleTaskList')
    })
  })

  // ── Story 1.5: Table toolbar button ───────────────────────────────────

  describe('Story 1.5: Table toolbar button', () => {
    test('1.5-UNIT-004: toolbar renders a Table insert button', () => {
      render(<EditorToolbar editor={mockEditor} />)

      const tableButton = screen.getByTitle(/table/i)
      expect(tableButton).toBeInTheDocument()
    })

    test('1.5-UNIT-005: table button calls insertTable command', () => {
      const runFn = vi.fn()
      const chainMethods: string[] = []

      const chainProxy = (): Record<string, unknown> => {
        const proxy: Record<string, unknown> = new Proxy(
          {},
          {
            get: (_target, prop) => {
              if (prop === 'run') return runFn
              chainMethods.push(String(prop))
              return () => proxy
            },
          }
        )
        return proxy
      }

      const editor = createMockEditor({
        chain: () => chainProxy(),
      })

      render(<EditorToolbar editor={editor} />)

      const tableButton = screen.getByTitle(/table/i)
      fireEvent.click(tableButton)

      expect(chainMethods).toContain('insertTable')
    })
  })
})
