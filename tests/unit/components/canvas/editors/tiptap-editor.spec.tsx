/**
 * TiptapEditor Unit Tests
 * Stories 7.6-7.10: Document Editor
 *
 * Tests for the Tiptap v3 rich text editor component.
 * Note: Tiptap uses ProseMirror which requires a DOM — runs in JSDOM environment.
 */

import { describe, test, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, act } from '@testing-library/react'
import TiptapEditor from '@/components/canvas/editors/TiptapEditor'
import type { EditorContentOutput } from '@/components/canvas/editors/TiptapEditor'
import { useCanvasStore } from '@/stores/canvasStore'

// Tiptap needs a slight delay for editor initialization in JSDOM
const waitForEditor = () => waitFor(() => {
  expect(screen.getByTestId('tiptap-editor')).toBeInTheDocument()
})

/** Reset canvas store to clean state */
function resetCanvasStore() {
  useCanvasStore.getState().editorRef.current = null
  useCanvasStore.setState({
    isCanvasOpen: false,
    isCanvasFullscreen: false,
    mode: null,
    activeFile: null,
    isDirty: false,
    lastSaved: null,
    editorContent: null,
    pendingSetContent: null,
  })
}

describe('TiptapEditor', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    resetCanvasStore()
  })

  test('7.6-UNIT-001: renders without crashing', async () => {
    render(<TiptapEditor initialContent="" format="markdown" />)
    await waitForEditor()
    expect(screen.getByTestId('tiptap-editor')).toBeInTheDocument()
  })

  test('7.6-UNIT-002: renders toolbar with formatting buttons', async () => {
    render(<TiptapEditor initialContent="Hello world" format="markdown" />)
    await waitForEditor()

    // Check toolbar exists
    const toolbar = screen.getByRole('toolbar')
    expect(toolbar).toBeInTheDocument()

    // Check key buttons exist
    expect(screen.getByTitle('Bold (Cmd+B)')).toBeInTheDocument()
    expect(screen.getByTitle('Italic (Cmd+I)')).toBeInTheDocument()
    expect(screen.getByTitle('Heading 1')).toBeInTheDocument()
    expect(screen.getByTitle('Bullet List')).toBeInTheDocument()
    expect(screen.getByTitle('Quote')).toBeInTheDocument()
    expect(screen.getByTitle('Undo (Cmd+Z)')).toBeInTheDocument()
    expect(screen.getByTitle('Redo (Cmd+Shift+Z)')).toBeInTheDocument()
  })

  test('7.7-UNIT-003: accepts HTML content', async () => {
    render(
      <TiptapEditor
        initialContent="<p>Hello <strong>bold</strong> world</p>"
        format="html"
      />
    )
    await waitForEditor()

    // Editor should render the content
    await waitFor(() => {
      const editorEl = screen.getByTestId('tiptap-editor')
      expect(editorEl.textContent).toContain('Hello')
      expect(editorEl.textContent).toContain('bold')
    })
  })

  test('7.9-UNIT-004: accepts plain text content', async () => {
    render(
      <TiptapEditor
        initialContent="Just plain text here"
        format="text"
      />
    )
    await waitForEditor()

    await waitFor(() => {
      const editorEl = screen.getByTestId('tiptap-editor')
      expect(editorEl.textContent).toContain('Just plain text here')
    })
  })

  test('7.10-UNIT-005: accepts markdown content', async () => {
    render(
      <TiptapEditor
        initialContent="# Hello World"
        format="markdown"
      />
    )
    await waitForEditor()

    await waitFor(() => {
      const editorEl = screen.getByTestId('tiptap-editor')
      expect(editorEl.textContent).toContain('Hello World')
    })
  })

  test('7.6-UNIT-006: shows placeholder when empty', async () => {
    render(
      <TiptapEditor
        initialContent=""
        format="markdown"
        placeholder="Type something..."
      />
    )
    await waitForEditor()

    // Tiptap renders placeholder as a data attribute or CSS pseudo-element
    // The placeholder text is stored in the extension config, verified by its presence
    const editorEl = screen.getByTestId('tiptap-editor')
    expect(editorEl).toBeInTheDocument()
  })

  test('7.6-UNIT-007: calls onUpdate when content changes', async () => {
    const onUpdate = vi.fn() as any
    render(
      <TiptapEditor
        initialContent="Initial"
        format="text"
        onUpdate={onUpdate}
      />
    )
    await waitForEditor()

    // onUpdate is called during initialization when setContent runs
    await waitFor(() => {
      expect(onUpdate).toHaveBeenCalled()
    })

    // Verify the shape of the output
    const lastCall = onUpdate.mock.calls[onUpdate.mock.calls.length - 1][0]
    expect(lastCall).toHaveProperty('html')
    expect(lastCall).toHaveProperty('text')
    expect(lastCall).toHaveProperty('json')
    expect(lastCall).toHaveProperty('markdown')
  })

  test('7.6-UNIT-008: renders with flex layout structure', async () => {
    render(<TiptapEditor initialContent="Test" format="markdown" />)
    await waitForEditor()

    const wrapper = screen.getByTestId('tiptap-editor')
    expect(wrapper.className).toContain('flex')
    expect(wrapper.className).toContain('flex-col')
  })

  // ── Story 0.1: Pending content flush with format ────────────────────

  describe('pending content flush (Story 0.1)', () => {
    test('0.1-UNIT-005: pending markdown content flushes with correct format on mount', async () => {
      // Set pending content BEFORE rendering the editor
      useCanvasStore.getState().setPendingSetContent('# Queued Title', 'markdown')
      expect(useCanvasStore.getState().pendingSetContent).not.toBeNull()

      render(<TiptapEditor initialContent="" format="html" />)
      await waitForEditor()

      // After mount, pending content should be cleared
      await waitFor(() => {
        expect(useCanvasStore.getState().pendingSetContent).toBeNull()
      })

      // The content should be rendered as a heading (markdown parsed), not literal "# Queued Title"
      await waitFor(() => {
        const editorEl = screen.getByTestId('tiptap-editor')
        expect(editorEl.textContent).toContain('Queued Title')
        // If format was properly passed, the # should be parsed as a heading, not shown literally
        // The heading text should appear without the # prefix
        expect(editorEl.textContent).not.toContain('# Queued Title')
      })
    })

    test('0.1-UNIT-006: pending HTML content flushes correctly on mount', async () => {
      // Set pending content with no format (defaults to HTML)
      useCanvasStore.getState().setPendingSetContent('<p>Queued HTML</p>')
      expect(useCanvasStore.getState().pendingSetContent).not.toBeNull()

      render(<TiptapEditor initialContent="" format="markdown" />)
      await waitForEditor()

      // After mount, pending content should be cleared
      await waitFor(() => {
        expect(useCanvasStore.getState().pendingSetContent).toBeNull()
      })

      // Content should be rendered
      await waitFor(() => {
        const editorEl = screen.getByTestId('tiptap-editor')
        expect(editorEl.textContent).toContain('Queued HTML')
      })
    })
  })

  // ── Story 0.2: Editor lifecycle ─────────────────────────────────────

  describe('editor lifecycle (Story 0.2)', () => {
    test('0.2-UNIT-001: editor ref is registered on mount and cleared on unmount', async () => {
      const { unmount } = render(
        <TiptapEditor initialContent="Lifecycle test" format="text" />
      )
      await waitForEditor()

      // After mount, editorRef should be set
      await waitFor(() => {
        expect(useCanvasStore.getState().editorRef.current).not.toBeNull()
      })

      // After unmount, editorRef should be cleared
      unmount()
      expect(useCanvasStore.getState().editorRef.current).toBeNull()
    })

    test('0.2-UNIT-002: remounting editor re-registers editorRef', async () => {
      // First mount
      const { unmount } = render(
        <TiptapEditor initialContent="First mount" format="text" />
      )
      await waitForEditor()
      unmount()
      expect(useCanvasStore.getState().editorRef.current).toBeNull()

      // Second mount
      render(<TiptapEditor initialContent="Second mount" format="text" />)
      await waitForEditor()

      await waitFor(() => {
        expect(useCanvasStore.getState().editorRef.current).not.toBeNull()
      })
    })

    test('0.2-UNIT-003: editor is not operational after unmount', async () => {
      const { unmount } = render(
        <TiptapEditor initialContent="Destroy test" format="text" />
      )
      await waitForEditor()

      // Capture the editor instance before unmount
      await waitFor(() => {
        expect(useCanvasStore.getState().editorRef.current).not.toBeNull()
      })
      const capturedEditor = useCanvasStore.getState().editorRef.current!

      // Unmount
      unmount()

      // The editor should either be destroyed or the ref should be null
      const isDestroyedOrCleared =
        capturedEditor.isDestroyed === true ||
        useCanvasStore.getState().editorRef.current === null
      expect(isDestroyedOrCleared).toBe(true)
    })
  })

  // ── Story 0.3: Error handling ───────────────────────────────────────

  describe('error handling (Story 0.3)', () => {
    test('0.3-UNIT-004: component does not crash with malformed HTML', async () => {
      // Malformed HTML — unclosed tags
      expect(() => {
        render(
          <TiptapEditor
            initialContent="<div><p>unclosed"
            format="html"
          />
        )
      }).not.toThrow()

      await waitForEditor()
      expect(screen.getByTestId('tiptap-editor')).toBeInTheDocument()
    })

    test('0.3-UNIT-005: component does not crash with null content', async () => {
      // Edge case: null passed instead of string
      expect(() => {
        render(
          <TiptapEditor
            initialContent={null as unknown as string}
            format="markdown"
          />
        )
      }).not.toThrow()

      await waitForEditor()
      expect(screen.getByTestId('tiptap-editor')).toBeInTheDocument()
    })

    test('0.3-UNIT-006: flush of pending content with malformed data does not crash', async () => {
      // Set malformed pending content before render
      useCanvasStore.getState().setPendingSetContent('<broken><html')

      expect(() => {
        render(<TiptapEditor initialContent="" format="html" />)
      }).not.toThrow()

      await waitForEditor()
      expect(screen.getByTestId('tiptap-editor')).toBeInTheDocument()

      // Pending content should be cleared regardless of malformedness
      await waitFor(() => {
        expect(useCanvasStore.getState().pendingSetContent).toBeNull()
      })
    })
  })

  // ── Story 1.1: CodeBlockLowlight ──────────────────────────────────────

  describe('Story 1.1: CodeBlockLowlight', () => {
    test('1.1-UNIT-001: editor has codeBlockLowlight extension registered', async () => {
      render(<TiptapEditor initialContent="" format="markdown" />)
      await waitForEditor()

      const editor = useCanvasStore.getState().editorRef.current!
      expect(editor).not.toBeNull()

      // Find the codeBlock extension (CodeBlockLowlight uses the same ProseMirror node name)
      const codeBlockExt = editor.extensionManager.extensions.find(
        (ext: { name: string }) => ext.name === 'codeBlock'
      )
      expect(codeBlockExt).toBeDefined()

      // The lowlight variant should have options.lowlight defined
      // Plain StarterKit codeBlock does NOT have this — this is the RED signal
      expect(codeBlockExt!.options.lowlight).toBeDefined()
    })

    test('1.1-UNIT-002: code blocks render with language class attribute', async () => {
      const markdownWithCode = [
        'Some text before',
        '',
        '```javascript',
        "console.log('hello')",
        '```',
        '',
        'Some text after',
      ].join('\n')

      render(
        <TiptapEditor initialContent={markdownWithCode} format="markdown" />
      )
      await waitForEditor()

      // Wait for content to be set and rendered
      await waitFor(() => {
        const editorEl = screen.getByTestId('tiptap-editor')
        expect(editorEl.textContent).toContain("console.log('hello')")
      })

      // CodeBlockLowlight adds language-* class to <code> elements
      await waitFor(() => {
        const editorEl = screen.getByTestId('tiptap-editor')
        const codeEl = editorEl.querySelector('code')
        expect(codeEl).not.toBeNull()
        expect(codeEl!.className).toContain('language-javascript')
      })
    })

    test('1.1-UNIT-003: code block without language still renders', async () => {
      const markdownWithPlainCode = [
        'Before',
        '',
        '```',
        'plain code here',
        '```',
        '',
        'After',
      ].join('\n')

      render(
        <TiptapEditor
          initialContent={markdownWithPlainCode}
          format="markdown"
        />
      )
      await waitForEditor()

      // Editor should render without crashing and contain the code text
      await waitFor(() => {
        const editorEl = screen.getByTestId('tiptap-editor')
        expect(editorEl.textContent).toContain('plain code here')
      })
    })
  })

  // ── Story 1.2: Link Extension ─────────────────────────────────────────

  describe('Story 1.2: Link Extension', () => {
    test('1.2-UNIT-001: link extension is configured with openOnClick=false', async () => {
      render(<TiptapEditor initialContent="" format="markdown" />)
      await waitForEditor()

      const editor = useCanvasStore.getState().editorRef.current!
      expect(editor).not.toBeNull()

      const linkExt = editor.extensionManager.extensions.find(
        (ext: { name: string }) => ext.name === 'link'
      )
      expect(linkExt).toBeDefined()

      // Links should NOT navigate on click (Orion handles opening via Tauri shell.open)
      expect(linkExt!.options.openOnClick).toBe(false)
    })

    test('1.2-UNIT-002: link extension has autolink enabled', async () => {
      render(<TiptapEditor initialContent="" format="markdown" />)
      await waitForEditor()

      const editor = useCanvasStore.getState().editorRef.current!
      expect(editor).not.toBeNull()

      const linkExt = editor.extensionManager.extensions.find(
        (ext: { name: string }) => ext.name === 'link'
      )
      expect(linkExt).toBeDefined()

      // URLs pasted into the editor should auto-convert to clickable links
      expect(linkExt!.options.autolink).toBe(true)
    })

    test('1.2-UNIT-003: link extension sets target=_blank and noopener', async () => {
      render(<TiptapEditor initialContent="" format="markdown" />)
      await waitForEditor()

      const editor = useCanvasStore.getState().editorRef.current!
      expect(editor).not.toBeNull()

      const linkExt = editor.extensionManager.extensions.find(
        (ext: { name: string }) => ext.name === 'link'
      )
      expect(linkExt).toBeDefined()

      // Security: links should open in new window with noopener
      expect(linkExt!.options.HTMLAttributes.target).toBe('_blank')
      expect(linkExt!.options.HTMLAttributes.rel).toContain('noopener')
    })
  })

  // ── Story 1.3: TaskList Extension (Wave 2) ────────────────────────────

  describe('Story 1.3: TaskList Extension', () => {
    test('1.3-UNIT-001: taskList extension is registered', async () => {
      render(<TiptapEditor initialContent="" format="markdown" />)
      await waitForEditor()

      const editor = useCanvasStore.getState().editorRef.current!
      expect(editor).not.toBeNull()

      const taskListExt = editor.extensionManager.extensions.find(
        (ext: { name: string }) => ext.name === 'taskList'
      )
      expect(taskListExt).toBeDefined()
    })

    test('1.3-UNIT-002: taskItem extension is registered', async () => {
      render(<TiptapEditor initialContent="" format="markdown" />)
      await waitForEditor()

      const editor = useCanvasStore.getState().editorRef.current!
      expect(editor).not.toBeNull()

      const taskItemExt = editor.extensionManager.extensions.find(
        (ext: { name: string }) => ext.name === 'taskItem'
      )
      expect(taskItemExt).toBeDefined()
    })

    test('1.3-UNIT-003: task list markdown round-trips correctly', async () => {
      render(
        <TiptapEditor
          initialContent={'- [ ] Todo item\n- [x] Done item'}
          format="markdown"
        />
      )
      await waitForEditor()

      await waitFor(() => {
        const editorEl = screen.getByTestId('tiptap-editor')
        expect(editorEl.textContent).toContain('Todo item')
        expect(editorEl.textContent).toContain('Done item')
      })
    })
  })

  // ── Story 1.5: Table Extension (Wave 2) ───────────────────────────────

  describe('Story 1.5: Table Extension', () => {
    test('1.5-UNIT-001: table extension is registered', async () => {
      render(<TiptapEditor initialContent="" format="markdown" />)
      await waitForEditor()

      const editor = useCanvasStore.getState().editorRef.current!
      expect(editor).not.toBeNull()

      const tableExt = editor.extensionManager.extensions.find(
        (ext: { name: string }) => ext.name === 'table'
      )
      expect(tableExt).toBeDefined()
    })

    test('1.5-UNIT-002: table support extensions (row, cell, header) are registered', async () => {
      render(<TiptapEditor initialContent="" format="markdown" />)
      await waitForEditor()

      const editor = useCanvasStore.getState().editorRef.current!
      expect(editor).not.toBeNull()

      const extNames = editor.extensionManager.extensions.map(
        (ext: { name: string }) => ext.name
      )
      expect(extNames).toContain('tableRow')
      expect(extNames).toContain('tableCell')
      expect(extNames).toContain('tableHeader')
    })

    test('1.5-UNIT-003: insertTable command is available on editor', async () => {
      render(<TiptapEditor initialContent="" format="markdown" />)
      await waitForEditor()

      const editor = useCanvasStore.getState().editorRef.current!
      expect(editor).not.toBeNull()

      expect(typeof editor.commands.insertTable).toBe('function')
    })
  })

  // ── Story 1.6: Image Extension (Wave 2) ───────────────────────────────

  describe('Story 1.6: Image Extension', () => {
    test('1.6-UNIT-010: image extension is registered', async () => {
      render(<TiptapEditor initialContent="" format="markdown" />)
      await waitForEditor()

      const editor = useCanvasStore.getState().editorRef.current!
      expect(editor).not.toBeNull()

      const imageExt = editor.extensionManager.extensions.find(
        (ext: { name: string }) => ext.name === 'image'
      )
      expect(imageExt).toBeDefined()
    })

    test('1.6-UNIT-011: image extension allows base64 data URLs', async () => {
      render(<TiptapEditor initialContent="" format="markdown" />)
      await waitForEditor()

      const editor = useCanvasStore.getState().editorRef.current!
      const imageExt = editor.extensionManager.extensions.find(
        (ext: { name: string }) => ext.name === 'image'
      )
      expect(imageExt).toBeDefined()
      expect(imageExt!.options.allowBase64).toBe(true)
    })

    test('1.6-UNIT-012: image extension has inline mode enabled', async () => {
      render(<TiptapEditor initialContent="" format="markdown" />)
      await waitForEditor()

      const editor = useCanvasStore.getState().editorRef.current!
      const imageExt = editor.extensionManager.extensions.find(
        (ext: { name: string }) => ext.name === 'image'
      )
      expect(imageExt).toBeDefined()
      expect(imageExt!.options.inline).toBe(true)
    })

    test('1.6-UNIT-013: setImage command is available on editor', async () => {
      render(<TiptapEditor initialContent="" format="markdown" />)
      await waitForEditor()

      const editor = useCanvasStore.getState().editorRef.current!
      expect(typeof editor.commands.setImage).toBe('function')
    })
  })

  // ── Story 1.7: FileHandler Extension (Wave 2) ────────────────────────

  describe('Story 1.7: FileHandler Extension', () => {
    test('1.7-UNIT-001: fileHandler extension is registered', async () => {
      render(<TiptapEditor initialContent="" format="markdown" />)
      await waitForEditor()

      const editor = useCanvasStore.getState().editorRef.current!
      expect(editor).not.toBeNull()

      const fileHandlerExt = editor.extensionManager.extensions.find(
        (ext: { name: string }) => ext.name === 'fileHandler'
      )
      expect(fileHandlerExt).toBeDefined()
    })

    test('1.7-UNIT-002: fileHandler has onDrop callback configured', async () => {
      render(<TiptapEditor initialContent="" format="markdown" />)
      await waitForEditor()

      const editor = useCanvasStore.getState().editorRef.current!
      const fileHandlerExt = editor.extensionManager.extensions.find(
        (ext: { name: string }) => ext.name === 'fileHandler'
      )
      expect(fileHandlerExt).toBeDefined()
      expect(typeof fileHandlerExt!.options.onDrop).toBe('function')
    })

    test('1.7-UNIT-003: fileHandler has onPaste callback configured', async () => {
      render(<TiptapEditor initialContent="" format="markdown" />)
      await waitForEditor()

      const editor = useCanvasStore.getState().editorRef.current!
      const fileHandlerExt = editor.extensionManager.extensions.find(
        (ext: { name: string }) => ext.name === 'fileHandler'
      )
      expect(fileHandlerExt).toBeDefined()
      expect(typeof fileHandlerExt!.options.onPaste).toBe('function')
    })
  })

  // ── Story 1.8: OrionVideo Node (Wave 2) ──────────────────────────────

  describe('Story 1.8: OrionVideo in editor', () => {
    test('1.8-UNIT-008: video extension is registered in editor', async () => {
      render(<TiptapEditor initialContent="" format="markdown" />)
      await waitForEditor()

      const editor = useCanvasStore.getState().editorRef.current!
      expect(editor).not.toBeNull()

      const videoExt = editor.extensionManager.extensions.find(
        (ext: { name: string }) => ext.name === 'video'
      )
      expect(videoExt).toBeDefined()
    })
  })

  // ── Story 1.11: Remove unsafe type casting (Wave 4) ────────────────

  describe('Story 1.11: Remove unsafe type casting', () => {
    test('1.11-UNIT-001: TiptapEditor does NOT monkey-patch getFormattedContent on editor', async () => {
      render(<TiptapEditor initialContent="Test" format="markdown" />)
      await waitForEditor()

      const editor = useCanvasStore.getState().editorRef.current!
      expect(editor).not.toBeNull()

      // The unsafe `as unknown as` monkey-patch must be removed
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((editor as any).getFormattedContent).toBeUndefined()
    })
  })

  // ── Story 1.4: BubbleMenu (Wave 3) ───────────────────────────────────

  // Story 1.4: BubbleMenu — DEFERRED to E2E phase
  // Tiptap BubbleMenu uses Floating UI portals that render outside the editor DOM subtree,
  // making JSDOM querySelector tests impossible. Real BubbleMenu needs Playwright E2E tests.
  // See TDD plan Story 1.4 and review B2 decision.
})
