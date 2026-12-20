/**
 * TiptapEditor Component
 * Stories 7.6-7.10: Document Editor
 *
 * Rich text editor using Tiptap v3. Supports markdown, HTML, and plain text.
 * Optimized for React 19 with shouldRerenderOnTransaction: false.
 */

'use client'

import { useEffect, useRef } from 'react'
import { useEditor, EditorContent } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import CodeBlockLowlight from '@tiptap/extension-code-block-lowlight'
import { common, createLowlight } from 'lowlight'
import { Markdown } from '@tiptap/markdown'
import Placeholder from '@tiptap/extension-placeholder'
import TaskList from '@tiptap/extension-task-list'
import TaskItem from '@tiptap/extension-task-item'
import { Table } from '@tiptap/extension-table'
import { TableRow } from '@tiptap/extension-table-row'
import { TableCell } from '@tiptap/extension-table-cell'
import { TableHeader } from '@tiptap/extension-table-header'
import Image from '@tiptap/extension-image'
import { FileHandler } from '@tiptap/extension-file-handler'
import { OrionVideo } from './extensions/video-node'
import { LinkShortcut } from './extensions/link-shortcut'
import { SlashCommands } from './extensions/slash-commands'
import { CalloutExtension } from './extensions/callout-node'
import { WikiLink } from './extensions/wiki-link'
import { EditorToolbar } from './EditorToolbar'
import { TiptapSelectionBridge } from './TiptapSelectionBridge'
import { useCanvasStore } from '@/stores/canvasStore'
import { useProjectStore } from '@/stores/projectStore'
import { useParaEntityIndex } from '@/hooks/useParaEntityIndex'
import { logger } from '@/lib/logger'

const lowlight = createLowlight(common)

export type EditorFormat = 'markdown' | 'html' | 'text'

export interface EditorContentOutput {
  html: string
  markdown: string
  text: string
  json: Record<string, unknown>
}

export interface TiptapEditorProps {
  /** Initial file content to load */
  initialContent: string
  /** Format of the initial content */
  format: EditorFormat
  /** Called when editor content changes */
  onUpdate?: (content: EditorContentOutput) => void
  /** Placeholder text when editor is empty */
  placeholder?: string
  /** Whether the editor content is editable. Defaults to true. */
  editable?: boolean
  /**
   * Mounted outside the canvas (e.g. Library FilePreview). Skips the
   * canvas-store couplings: editorRef registration (the MCP set_content
   * bridge target), pendingSetContent flush, and the selection-toolbar
   * bridge — a standalone editor must never intercept canvas traffic.
   */
  standalone?: boolean
}

export default function TiptapEditor({
  initialContent,
  format,
  onUpdate,
  placeholder = 'Start writing...',
  editable,
  standalone = false,
}: TiptapEditorProps) {
  const contentContainerRef = useRef<HTMLDivElement>(null)
  const { search: wikiLinkSearch } = useParaEntityIndex()

  const editor = useEditor({
    editable: editable ?? true,
    // Performance: prevent re-render on every transaction (React 19 optimization)
    shouldRerenderOnTransaction: false,
    // Required for Next.js SSR compatibility
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({
        // Disable built-in codeBlock — replaced by CodeBlockLowlight (Story 1.1)
        codeBlock: false,
        // Configure Link extension (Story 1.2)
        link: {
          openOnClick: false,
          autolink: true,
          HTMLAttributes: { target: '_blank', rel: 'noopener noreferrer' },
        },
      }),
      CodeBlockLowlight.configure({ lowlight }),
      Markdown,
      Placeholder.configure({
        placeholder,
      }),
      // Story 1.3: TaskList + TaskItem
      TaskList,
      TaskItem.configure({ nested: true }),
      // Story 1.5: Table extensions
      Table.configure({ resizable: false }),
      TableRow,
      TableCell,
      TableHeader,
      // Story 1.6: Image extension
      Image.configure({ inline: true, allowBase64: true }),
      // Story 1.7: FileHandler extension
      FileHandler.configure({
        onDrop: (_editor, files, _pos) => {
          // DEFERRED(Canvas-Phase-2): Save dropped files to ~/Orion/assets/, insert as image nodes
          logger.debug('[FileHandler] drop', files.length, 'files')
        },
        onPaste: (_editor, files) => {
          // DEFERRED(Canvas-Phase-2): Save pasted files to ~/Orion/assets/, insert as image nodes
          logger.debug('[FileHandler] paste', files.length, 'files')
        },
      }),
      // Story 1.8: Custom video node
      OrionVideo,
      // Cmd+K / Ctrl+K shortcut for link toggle
      LinkShortcut,
      // Slash commands: '/' menu for inserting block types
      SlashCommands,
      // Callout blocks: info/warning highlighted boxes
      CalloutExtension,
      // Wiki-links: [[entity]] autocomplete for PARA entities
      WikiLink,
    ],
    onUpdate: ({ editor: e }) => {
      if (onUpdate) {
        onUpdate({
          html: e.getHTML(),
          markdown: e.getMarkdown(),
          text: e.getText(),
          json: e.getJSON() as Record<string, unknown>,
        })
      }
    },
  })

  // Inject PARA entity search into the WikiLink extension's storage slot.
  // The extension declares `addStorage({ searchFn: null })` and reads it at
  // runtime via `editor.storage.wikiLink.searchFn`; without this assignment
  // [[ autocomplete returns no results.
  useEffect(() => {
    if (!editor || editor.isDestroyed) return
    ;(editor.storage as { wikiLink?: { searchFn: typeof wikiLinkSearch | null } }).wikiLink!.searchFn = wikiLinkSearch
  }, [editor, wikiLinkSearch])

  // Load initial content when editor is ready or content changes
  useEffect(() => {
    if (!editor || editor.isDestroyed) return

    if (!initialContent) {
      editor.commands.clearContent()
      return
    }

    switch (format) {
      case 'markdown': {
        // Split inline task items onto separate lines. AI-generated markdown
        // sometimes concatenates "- [ ] A - [ ] B" on one line.
        const normalized = initialContent.replace(/ - (\[[ xX]\])/g, '\n- $1')
        editor.commands.setContent(normalized, { contentType: 'markdown' })
        break
      }
      case 'html':
        editor.commands.setContent(initialContent)
        break
      case 'text': {
        // Escape HTML entities before wrapping in paragraph tags (defense-in-depth)
        const escaped = initialContent
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
        editor.commands.setContent(
          `<p>${escaped.replace(/\n\n/g, '</p><p>').replace(/\n/g, '<br>')}</p>`
        )
        break
      }
    }
  }, [editor, initialContent, format])

  // Register editor ref for imperative access (MCP set_content bridge)
  useEffect(() => {
    if (standalone) return
    if (!editor || editor.isDestroyed) return

    // Register
    useCanvasStore.getState().editorRef.current = editor

    // Flush any content queued before editor mounted
    const pending = useCanvasStore.getState().pendingSetContent
    if (pending) {
      if (pending.format === 'markdown') {
        editor.commands.setContent(pending.content, { contentType: 'markdown' })
      } else {
        editor.commands.setContent(pending.content)
      }
      useCanvasStore.getState().clearPendingSetContent()
      useCanvasStore.getState().setDirty(true)
    }

    return () => {
      // Only clear if this editor is still the registered one
      if (useCanvasStore.getState().editorRef.current === editor) {
        useCanvasStore.getState().editorRef.current = null
      }
    }
  }, [editor, standalone])

  return (
    <div className="flex flex-col h-full" data-testid="tiptap-editor">
      {(editable ?? true) && <EditorToolbar editor={editor} />}
      {!standalone && (
        <TiptapSelectionBridge editor={editor} containerRef={contentContainerRef} />
      )}
      <div ref={contentContainerRef} className="flex-1 overflow-y-auto bg-orion-surface">
        <EditorContent
          editor={editor}
          className="prose prose-sm max-w-none p-6 min-h-full
            text-orion-fg
            prose-headings:text-orion-fg
            prose-p:text-orion-fg
            prose-a:text-orion-gold prose-a:no-underline hover:prose-a:underline
            prose-strong:text-orion-fg
            prose-code:text-orion-code-fg prose-code:bg-orion-code-bg
            prose-blockquote:border-orion-border prose-blockquote:text-orion-fg-muted
            prose-pre:bg-orion-code-bg prose-pre:text-orion-code-fg
            focus-within:outline-hidden"
        />
      </div>
    </div>
  )
}
