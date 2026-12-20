/**
 * Toolbar Reactivity Tests
 * Phase 4: useEditorState-driven toolbar state
 *
 * Tests that EditorToolbar correctly reads reactive state from useToolbarState
 * hook instead of stale editor.isActive() calls.
 */

import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'

// Mock @tiptap/react -- factory must NOT reference outer variables (vitest hoisting)
vi.mock('@tiptap/react', () => ({
  useEditorState: vi.fn(),
}))

// Mock logger
vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), info: vi.fn(), debug: vi.fn(), warn: vi.fn() },
}))

// Get a typed reference to the mock AFTER vi.mock runs
import { useEditorState } from '@tiptap/react'
const mockUseEditorState = vi.mocked(useEditorState)

import { EditorToolbar } from '@/components/canvas/editors/EditorToolbar'

/** Create a mock editor with chainable commands */
function createMockEditor(overrides: Record<string, unknown> = {}) {
  const chainMethods = {
    focus: vi.fn().mockReturnThis(),
    undo: vi.fn().mockReturnValue({ run: vi.fn() }),
    redo: vi.fn().mockReturnValue({ run: vi.fn() }),
    toggleBold: vi.fn().mockReturnValue({ run: vi.fn() }),
    toggleItalic: vi.fn().mockReturnValue({ run: vi.fn() }),
    toggleStrike: vi.fn().mockReturnValue({ run: vi.fn() }),
    toggleCode: vi.fn().mockReturnValue({ run: vi.fn() }),
    toggleHeading: vi.fn().mockReturnValue({ run: vi.fn() }),
    toggleBulletList: vi.fn().mockReturnValue({ run: vi.fn() }),
    toggleOrderedList: vi.fn().mockReturnValue({ run: vi.fn() }),
    toggleBlockquote: vi.fn().mockReturnValue({ run: vi.fn() }),
    toggleLink: vi.fn().mockReturnValue({ run: vi.fn() }),
    setLink: vi.fn().mockReturnValue({ run: vi.fn() }),
    unsetLink: vi.fn().mockReturnValue({ run: vi.fn() }),
    toggleTaskList: vi.fn().mockReturnValue({ run: vi.fn() }),
    setHorizontalRule: vi.fn().mockReturnValue({ run: vi.fn() }),
    insertTable: vi.fn().mockReturnValue({ run: vi.fn() }),
    setImage: vi.fn().mockReturnValue({ run: vi.fn() }),
    unsetAllMarks: vi.fn().mockReturnValue({ run: vi.fn() }),
    run: vi.fn(),
  }

  return {
    chain: vi.fn(() => chainMethods),
    can: vi.fn(() => ({
      undo: vi.fn().mockReturnValue(false),
      redo: vi.fn().mockReturnValue(false),
    })),
    isActive: vi.fn().mockReturnValue(false),
    getAttributes: vi.fn().mockReturnValue({}),
    state: { selection: { empty: false } },
    ...overrides,
  } as unknown as import('@tiptap/react').Editor
}

/** Default all-false toolbar state */
function defaultState() {
  return {
    canUndo: false,
    canRedo: false,
    isBold: false,
    isItalic: false,
    isStrike: false,
    isCode: false,
    isH1: false,
    isH2: false,
    isH3: false,
    isBulletList: false,
    isOrderedList: false,
    isBlockquote: false,
    isLink: false,
    isTaskList: false,
    linkHref: null as string | null,
  }
}

describe('Phase 4: Toolbar Reactivity via useEditorState', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('renders null when editor is null', () => {
    mockUseEditorState.mockReturnValue(defaultState())
    const { container } = render(<EditorToolbar editor={null} />)
    expect(container.innerHTML).toBe('')
  })

  test('undo button is disabled when canUndo is false', () => {
    const editor = createMockEditor()
    mockUseEditorState.mockReturnValue({ ...defaultState(), canUndo: false })
    render(<EditorToolbar editor={editor} />)

    const undoBtn = screen.getByTitle('Undo (Cmd+Z)')
    expect(undoBtn).toBeDisabled()
  })

  test('undo button is enabled when canUndo is true', () => {
    const editor = createMockEditor()
    mockUseEditorState.mockReturnValue({ ...defaultState(), canUndo: true })
    render(<EditorToolbar editor={editor} />)

    const undoBtn = screen.getByTitle('Undo (Cmd+Z)')
    expect(undoBtn).not.toBeDisabled()
  })

  test('redo button is disabled when canRedo is false', () => {
    const editor = createMockEditor()
    mockUseEditorState.mockReturnValue({ ...defaultState(), canRedo: false })
    render(<EditorToolbar editor={editor} />)

    const redoBtn = screen.getByTitle('Redo (Cmd+Shift+Z)')
    expect(redoBtn).toBeDisabled()
  })

  test('redo button is enabled when canRedo is true', () => {
    const editor = createMockEditor()
    mockUseEditorState.mockReturnValue({ ...defaultState(), canRedo: true })
    render(<EditorToolbar editor={editor} />)

    const redoBtn = screen.getByTitle('Redo (Cmd+Shift+Z)')
    expect(redoBtn).not.toBeDisabled()
  })

  test('bold button shows active state when isBold is true', () => {
    const editor = createMockEditor()
    mockUseEditorState.mockReturnValue({ ...defaultState(), isBold: true })
    render(<EditorToolbar editor={editor} />)

    const boldBtn = screen.getByTitle('Bold (Cmd+B)')
    // Active buttons get both gold text and gold background
    expect(boldBtn.className).toContain('text-orion-gold')
    expect(boldBtn.className).toContain('bg-orion-gold/20')
  })

  test('bold button shows inactive state when isBold is false', () => {
    const editor = createMockEditor()
    mockUseEditorState.mockReturnValue({ ...defaultState(), isBold: false })
    render(<EditorToolbar editor={editor} />)

    const boldBtn = screen.getByTitle('Bold (Cmd+B)')
    expect(boldBtn.className).toContain('text-orion-fg-muted')
    expect(boldBtn.className).not.toContain('text-orion-gold')
  })

  test('italic button reflects isItalic state', () => {
    const editor = createMockEditor()
    mockUseEditorState.mockReturnValue({ ...defaultState(), isItalic: true })
    render(<EditorToolbar editor={editor} />)

    const btn = screen.getByTitle('Italic (Cmd+I)')
    expect(btn.className).toContain('text-orion-gold')
  })

  test('strike button reflects isStrike state', () => {
    const editor = createMockEditor()
    mockUseEditorState.mockReturnValue({ ...defaultState(), isStrike: true })
    render(<EditorToolbar editor={editor} />)

    const btn = screen.getByTitle('Strikethrough')
    expect(btn.className).toContain('text-orion-gold')
  })

  test('code button reflects isCode state', () => {
    const editor = createMockEditor()
    mockUseEditorState.mockReturnValue({ ...defaultState(), isCode: true })
    render(<EditorToolbar editor={editor} />)

    const btn = screen.getByTitle('Inline Code')
    expect(btn.className).toContain('text-orion-gold')
  })

  test('heading buttons show correct active state for each level', () => {
    const editor = createMockEditor()

    // H1 active
    mockUseEditorState.mockReturnValue({ ...defaultState(), isH1: true })
    const { rerender } = render(<EditorToolbar editor={editor} />)
    expect(screen.getByTitle('Heading 1').className).toContain('text-orion-gold')
    expect(screen.getByTitle('Heading 2').className).toContain('text-orion-fg-muted')
    expect(screen.getByTitle('Heading 3').className).toContain('text-orion-fg-muted')

    // H2 active
    mockUseEditorState.mockReturnValue({ ...defaultState(), isH2: true })
    rerender(<EditorToolbar editor={editor} />)
    expect(screen.getByTitle('Heading 1').className).toContain('text-orion-fg-muted')
    expect(screen.getByTitle('Heading 2').className).toContain('text-orion-gold')

    // H3 active
    mockUseEditorState.mockReturnValue({ ...defaultState(), isH3: true })
    rerender(<EditorToolbar editor={editor} />)
    expect(screen.getByTitle('Heading 3').className).toContain('text-orion-gold')
  })

  test('multiple active states can coexist (bold + italic)', () => {
    const editor = createMockEditor()
    mockUseEditorState.mockReturnValue({ ...defaultState(), isBold: true, isItalic: true })
    render(<EditorToolbar editor={editor} />)

    expect(screen.getByTitle('Bold (Cmd+B)').className).toContain('text-orion-gold')
    expect(screen.getByTitle('Italic (Cmd+I)').className).toContain('text-orion-gold')
  })

  test('bulletList button reflects isBulletList state', () => {
    const editor = createMockEditor()
    mockUseEditorState.mockReturnValue({ ...defaultState(), isBulletList: true })
    render(<EditorToolbar editor={editor} />)

    expect(screen.getByTitle('Bullet List').className).toContain('text-orion-gold')
  })

  test('orderedList button reflects isOrderedList state', () => {
    const editor = createMockEditor()
    mockUseEditorState.mockReturnValue({ ...defaultState(), isOrderedList: true })
    render(<EditorToolbar editor={editor} />)

    expect(screen.getByTitle('Numbered List').className).toContain('text-orion-gold')
  })

  test('blockquote button reflects isBlockquote state', () => {
    const editor = createMockEditor()
    mockUseEditorState.mockReturnValue({ ...defaultState(), isBlockquote: true })
    render(<EditorToolbar editor={editor} />)

    expect(screen.getByTitle('Quote').className).toContain('text-orion-gold')
  })

  test('link button reflects isLink state', () => {
    const editor = createMockEditor()
    mockUseEditorState.mockReturnValue({ ...defaultState(), isLink: true })
    render(<EditorToolbar editor={editor} />)

    // Phase 5 updates the title to be dynamic
    const linkBtn = screen.getByTitle(/Link/)
    expect(linkBtn.className).toContain('text-orion-gold')
  })

  test('taskList button reflects isTaskList state', () => {
    const editor = createMockEditor()
    mockUseEditorState.mockReturnValue({ ...defaultState(), isTaskList: true })
    render(<EditorToolbar editor={editor} />)

    expect(screen.getByTitle('Task List').className).toContain('text-orion-gold')
  })

  test('useEditorState is called with editor and selector', () => {
    const editor = createMockEditor()
    mockUseEditorState.mockReturnValue(defaultState())
    render(<EditorToolbar editor={editor} />)

    expect(mockUseEditorState).toHaveBeenCalledWith(
      expect.objectContaining({
        editor,
        selector: expect.any(Function),
      })
    )
  })

  test('useEditorState is called even when editor is null (hooks before early return)', () => {
    mockUseEditorState.mockReturnValue(defaultState())
    render(<EditorToolbar editor={null} />)

    // Hook must be called even for null editor (React hooks rule)
    expect(mockUseEditorState).toHaveBeenCalledWith(
      expect.objectContaining({ editor: null })
    )
  })
})
