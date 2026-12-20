/**
 * Link & Image Button Tests
 * Phase 5: Fix link button toggleLink({ href: '' }) and image button setImage({ src: '' })
 *
 * Tests that link button opens an inline LinkInput for URL entry,
 * and image button prompts for a file instead of creating broken empty-href elements.
 */

import { describe, test, expect, vi, type Mock, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

// Mock @tiptap/react -- factory must NOT reference outer variables (vitest hoisting)
vi.mock('@tiptap/react', () => ({
  useEditorState: vi.fn(),
}))

// Mock logger
vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), info: vi.fn(), debug: vi.fn(), warn: vi.fn() },
}))

// Mock Button so LinkInput renders real clickable buttons in JSDOM
vi.mock('@/components/ui/button', () => ({
  Button: ({ children, onClick, disabled, ...props }: any) => (
    <button onClick={onClick} disabled={disabled} {...props}>{children}</button>
  ),
}))

// Get typed reference AFTER vi.mock
import { useEditorState } from '@tiptap/react'
const mockUseEditorState = vi.mocked(useEditorState)

import { EditorToolbar } from '@/components/canvas/editors/EditorToolbar'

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

function createMockEditor() {
  const run = vi.fn()
  const chainMethods: Record<string, Mock> = {}

  // Each chain method returns itself so they can be chained, except terminal methods
  const self = new Proxy(chainMethods, {
    get: (_target, prop) => {
      if (prop === 'run') return run
      if (!chainMethods[prop as string]) {
        chainMethods[prop as string] = vi.fn().mockReturnValue(self)
      }
      return chainMethods[prop as string]
    },
  })

  return {
    editor: {
      chain: vi.fn(() => self),
      can: vi.fn(() => ({
        undo: vi.fn().mockReturnValue(false),
        redo: vi.fn().mockReturnValue(false),
      })),
      isActive: vi.fn().mockReturnValue(false),
      getAttributes: vi.fn().mockReturnValue({}),
      state: { selection: { empty: false } },
    } as unknown as import('@tiptap/react').Editor,
    chainMethods,
    run,
  }
}

describe('Phase 5: Link Button Fix', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('link button shows "Add Link" title when not on a link', () => {
    const { editor } = createMockEditor()
    mockUseEditorState.mockReturnValue({ ...defaultState(), isLink: false })
    render(<EditorToolbar editor={editor} />)

    expect(screen.getByTitle('Add Link (Cmd+K)')).toBeInTheDocument()
  })

  test('link button shows "Remove Link" title when on a link', () => {
    const { editor } = createMockEditor()
    mockUseEditorState.mockReturnValue({ ...defaultState(), isLink: true, linkHref: 'https://example.com' })
    render(<EditorToolbar editor={editor} />)

    expect(screen.getByTitle('Remove Link (Cmd+K)')).toBeInTheDocument()
  })

  test('clicking link button when NOT on a link shows inline URL input', () => {
    const { editor } = createMockEditor()
    mockUseEditorState.mockReturnValue({ ...defaultState(), isLink: false })

    render(<EditorToolbar editor={editor} />)
    fireEvent.click(screen.getByTitle('Add Link (Cmd+K)'))

    // LinkInput should appear with the URL placeholder
    expect(screen.getByPlaceholderText('https://example.com')).toBeInTheDocument()
  })

  test('submitting a valid URL in LinkInput calls setLink with extendMarkRange', async () => {
    const user = userEvent.setup()
    const { editor, chainMethods } = createMockEditor()
    // Mock already has selection.empty = false (non-empty selection)
    mockUseEditorState.mockReturnValue({ ...defaultState(), isLink: false })

    render(<EditorToolbar editor={editor} />)
    fireEvent.click(screen.getByTitle('Add Link (Cmd+K)'))

    const input = screen.getByPlaceholderText('https://example.com')
    await user.clear(input)
    await user.type(input, 'https://example.com')
    await user.keyboard('{Enter}')

    expect(chainMethods['extendMarkRange']).toHaveBeenCalledWith('link')
    expect(chainMethods['setLink']).toHaveBeenCalledWith({ href: 'https://example.com' })
  })

  test('submitting URL with empty selection inserts URL as structured link text', async () => {
    const user = userEvent.setup()
    const { editor, chainMethods } = createMockEditor()
    // Override to empty/collapsed selection
    ;(editor as any).state = { selection: { empty: true } }
    mockUseEditorState.mockReturnValue({ ...defaultState(), isLink: false })

    render(<EditorToolbar editor={editor} />)
    fireEvent.click(screen.getByTitle('Add Link (Cmd+K)'))

    const input = screen.getByPlaceholderText('https://example.com')
    await user.clear(input)
    await user.type(input, 'https://example.com')
    await user.keyboard('{Enter}')

    expect(chainMethods['insertContent']).toHaveBeenCalledWith({
      type: 'text',
      text: 'https://example.com',
      marks: [{ type: 'link', attrs: { href: 'https://example.com' } }],
    })
  })

  test('clicking link button when ON a link calls unsetLink (no input shown)', () => {
    const { editor, chainMethods } = createMockEditor()
    mockUseEditorState.mockReturnValue({ ...defaultState(), isLink: true, linkHref: 'https://example.com' })

    render(<EditorToolbar editor={editor} />)
    fireEvent.click(screen.getByTitle('Remove Link (Cmd+K)'))

    // No LinkInput should appear
    expect(screen.queryByPlaceholderText('https://example.com')).not.toBeInTheDocument()
    expect(chainMethods['extendMarkRange']).toHaveBeenCalledWith('link')
    expect(chainMethods['unsetLink']).toHaveBeenCalled()
  })

  test('pressing Escape in LinkInput cancels without modifying document', async () => {
    const user = userEvent.setup()
    const { editor, chainMethods, run } = createMockEditor()
    mockUseEditorState.mockReturnValue({ ...defaultState(), isLink: false })

    render(<EditorToolbar editor={editor} />)
    fireEvent.click(screen.getByTitle('Add Link (Cmd+K)'))

    // LinkInput is visible
    const input = screen.getByPlaceholderText('https://example.com')
    expect(input).toBeInTheDocument()

    // Press Escape
    await user.keyboard('{Escape}')

    // LinkInput should be gone
    await waitFor(() => {
      expect(screen.queryByPlaceholderText('https://example.com')).not.toBeInTheDocument()
    })

    // Cancel restores focus but does not setLink or insertContent
    expect(chainMethods['setLink']).toBeUndefined()
    expect(chainMethods['insertContent']).toBeUndefined()
  })

  test('submitting empty "https://" URL does not create a link', async () => {
    const user = userEvent.setup()
    const { editor, chainMethods } = createMockEditor()
    mockUseEditorState.mockReturnValue({ ...defaultState(), isLink: false })

    render(<EditorToolbar editor={editor} />)
    fireEvent.click(screen.getByTitle('Add Link (Cmd+K)'))

    const input = screen.getByPlaceholderText('https://example.com')
    // Clear and type just "https://" — the default that should be treated as empty
    await user.clear(input)
    await user.type(input, 'https://')

    // Apply button should be disabled
    const applyButton = screen.getByText('Apply')
    expect(applyButton).toBeDisabled()

    // Even pressing Enter should not create a link
    await user.keyboard('{Enter}')
    expect(chainMethods['setLink']).toBeUndefined()
    expect(chainMethods['insertContent']).toBeUndefined()
  })
})

describe('Phase 5: Image Button Fix', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('clicking image button triggers hidden file input', () => {
    const { editor } = createMockEditor()
    mockUseEditorState.mockReturnValue(defaultState())

    render(<EditorToolbar editor={editor} />)
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
    expect(fileInput).toBeTruthy()
    expect(fileInput.accept).toBe('image/*')
    expect(fileInput.className).toContain('hidden')
  })

  test('selecting an image file calls setImage with data URL', async () => {
    const { editor, chainMethods } = createMockEditor()
    mockUseEditorState.mockReturnValue(defaultState())

    // Mock FileReader as a class
    const mockDataUrl = 'data:image/png;base64,abc123'
    let capturedOnload: (() => void) | null = null
    class MockFileReader {
      result = mockDataUrl
      onload: (() => void) | null = null
      readAsDataURL() {
        capturedOnload = this.onload
      }
    }
    vi.stubGlobal('FileReader', MockFileReader)

    render(<EditorToolbar editor={editor} />)
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement

    const file = new File(['pixels'], 'test.png', { type: 'image/png' })
    fireEvent.change(fileInput, { target: { files: [file] } })

    // Trigger the onload callback that was captured during readAsDataURL
    capturedOnload!()

    expect(chainMethods['setImage']).toHaveBeenCalledWith({ src: mockDataUrl })

    vi.unstubAllGlobals()
  })

  test('no file selected does not insert image', () => {
    const { editor, run } = createMockEditor()
    mockUseEditorState.mockReturnValue(defaultState())

    render(<EditorToolbar editor={editor} />)
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement

    fireEvent.change(fileInput, { target: { files: [] } })

    expect(run).not.toHaveBeenCalled()
  })
})
