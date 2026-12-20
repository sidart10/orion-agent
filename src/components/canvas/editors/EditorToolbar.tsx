/**
 * EditorToolbar Component
 * Story 7.7: Rich Text Toolbar
 *
 * Formatting toolbar for the Tiptap document editor.
 * Uses Lucide icons and orion design tokens.
 */

'use client'

import { useRef, useState, useEffect } from 'react'
import { cn } from '@/lib/utils'
import {
  Bold,
  Italic,
  Strikethrough,
  Code,
  Heading1,
  Heading2,
  Heading3,
  List,
  ListOrdered,
  Quote,
  Minus,
  Undo2,
  Redo2,
  Link2,
  ListTodo,
  Table,
  ImagePlus,
  RemoveFormatting,
} from 'lucide-react'
import { useEditorState } from '@tiptap/react'
import type { Editor } from '@tiptap/react'
import { LinkInput } from './LinkInput'

interface EditorToolbarProps {
  editor: Editor | null
}

interface ToolbarButtonProps {
  onClick: () => void
  isActive?: boolean
  disabled?: boolean
  title: string
  children: React.ReactNode
}

function ToolbarButton({ onClick, isActive, disabled, title, children }: ToolbarButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={cn(
        'p-1.5 rounded transition-colors duration-100',
        'min-w-[28px] min-h-[28px] flex items-center justify-center',
        'focus:outline-hidden focus-visible:outline focus-visible:outline-2',
        'focus-visible:outline-orion-gold focus-visible:outline-offset-1',
        isActive
          ? 'bg-orion-gold/20 text-orion-gold'
          : 'text-orion-fg-muted hover:text-orion-fg hover:bg-orion-surface',
        disabled && 'opacity-40 cursor-not-allowed'
      )}
    >
      {children}
    </button>
  )
}

function ToolbarDivider() {
  return <div className="w-px h-5 bg-orion-border mx-1" />
}

/** Default toolbar state when editor is null or not yet ready. */
const DEFAULT_TOOLBAR_STATE = {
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
  linkHref: '' as string | null,
}

/** Subscribe to editor state slices needed by toolbar buttons.
 *  Only triggers re-render when these specific values change. */
function useToolbarState(editor: Editor | null) {
  const state = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      if (!e) return DEFAULT_TOOLBAR_STATE
      return {
        canUndo: e.can().undo(),
        canRedo: e.can().redo(),
        isBold: e.isActive('bold'),
        isItalic: e.isActive('italic'),
        isStrike: e.isActive('strike'),
        isCode: e.isActive('code'),
        isH1: e.isActive('heading', { level: 1 }),
        isH2: e.isActive('heading', { level: 2 }),
        isH3: e.isActive('heading', { level: 3 }),
        isBulletList: e.isActive('bulletList'),
        isOrderedList: e.isActive('orderedList'),
        isBlockquote: e.isActive('blockquote'),
        isLink: e.isActive('link'),
        isTaskList: e.isActive('taskList'),
        linkHref: e.isActive('link') ? (e.getAttributes('link').href as string | null) : null,
      }
    },
  })
  // useEditorState returns T|null when editor is Editor|null,
  // but our selector always returns a value (handles null editor internally)
  return state ?? DEFAULT_TOOLBAR_STATE
}

export function EditorToolbar({ editor }: EditorToolbarProps) {
  const state = useToolbarState(editor)
  const imageInputRef = useRef<HTMLInputElement>(null)
  const [showLinkInput, setShowLinkInput] = useState(false)

  // Listen for Cmd+K shortcut dispatched from LinkShortcut extension
  useEffect(() => {
    const handler = () => {
      if (!editor) return
      if (state.isLink) {
        editor.chain().focus().extendMarkRange('link').unsetLink().run()
      } else {
        setShowLinkInput(true)
      }
    }
    document.addEventListener('tiptap:link-shortcut', handler)
    return () => document.removeEventListener('tiptap:link-shortcut', handler)
  }, [editor, state.isLink])

  if (!editor) return null

  const handleImageInsert = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        editor.chain().focus().setImage({ src: reader.result }).run()
      }
    }
    reader.readAsDataURL(file)
    // Reset so the same file can be re-selected
    e.target.value = ''
  }

  const handleLinkToggle = () => {
    // If already on a link, remove it
    if (state.isLink) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run()
      return
    }
    // Show inline input instead of window.prompt()
    setShowLinkInput(true)
  }

  const handleLinkSubmit = (href: string) => {
    setShowLinkInput(false)
    if (editor.state.selection.empty) {
      // Use structured content API — NOT raw HTML template literals.
      // Raw `insertContent(\`<a href="${href}">...\`)` is an XSS vector.
      editor.chain().focus().insertContent({
        type: 'text',
        text: href,
        marks: [{ type: 'link', attrs: { href } }],
      }).run()
    } else {
      editor.chain().focus().extendMarkRange('link').setLink({ href }).run()
    }
  }

  const handleLinkCancel = () => {
    setShowLinkInput(false)
    editor.chain().focus().run()
  }

  return (
    <>
    <div
      className="flex items-center gap-0.5 px-4 py-2 border-b border-orion-border bg-orion-bg"
      role="toolbar"
      aria-label="Text formatting"
    >
      {/* Undo / Redo */}
      <ToolbarButton
        onClick={() => editor.chain().focus().undo().run()}
        disabled={!state.canUndo}
        title="Undo (Cmd+Z)"
      >
        <Undo2 className="w-4 h-4" />
      </ToolbarButton>
      <ToolbarButton
        onClick={() => editor.chain().focus().redo().run()}
        disabled={!state.canRedo}
        title="Redo (Cmd+Shift+Z)"
      >
        <Redo2 className="w-4 h-4" />
      </ToolbarButton>

      <ToolbarDivider />

      {/* Text formatting */}
      <ToolbarButton
        onClick={() => editor.chain().focus().toggleBold().run()}
        isActive={state.isBold}
        title="Bold (Cmd+B)"
      >
        <Bold className="w-4 h-4" />
      </ToolbarButton>
      <ToolbarButton
        onClick={() => editor.chain().focus().toggleItalic().run()}
        isActive={state.isItalic}
        title="Italic (Cmd+I)"
      >
        <Italic className="w-4 h-4" />
      </ToolbarButton>
      <ToolbarButton
        onClick={() => editor.chain().focus().toggleStrike().run()}
        isActive={state.isStrike}
        title="Strikethrough"
      >
        <Strikethrough className="w-4 h-4" />
      </ToolbarButton>
      <ToolbarButton
        onClick={() => editor.chain().focus().toggleCode().run()}
        isActive={state.isCode}
        title="Inline Code"
      >
        <Code className="w-4 h-4" />
      </ToolbarButton>

      <ToolbarDivider />

      {/* Headings */}
      <ToolbarButton
        onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()}
        isActive={state.isH1}
        title="Heading 1"
      >
        <Heading1 className="w-4 h-4" />
      </ToolbarButton>
      <ToolbarButton
        onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}
        isActive={state.isH2}
        title="Heading 2"
      >
        <Heading2 className="w-4 h-4" />
      </ToolbarButton>
      <ToolbarButton
        onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()}
        isActive={state.isH3}
        title="Heading 3"
      >
        <Heading3 className="w-4 h-4" />
      </ToolbarButton>

      <ToolbarDivider />

      {/* Lists */}
      <ToolbarButton
        onClick={() => editor.chain().focus().toggleBulletList().run()}
        isActive={state.isBulletList}
        title="Bullet List"
      >
        <List className="w-4 h-4" />
      </ToolbarButton>
      <ToolbarButton
        onClick={() => editor.chain().focus().toggleOrderedList().run()}
        isActive={state.isOrderedList}
        title="Numbered List"
      >
        <ListOrdered className="w-4 h-4" />
      </ToolbarButton>

      <ToolbarDivider />

      {/* Block elements */}
      <ToolbarButton
        onClick={() => editor.chain().focus().toggleBlockquote().run()}
        isActive={state.isBlockquote}
        title="Quote"
      >
        <Quote className="w-4 h-4" />
      </ToolbarButton>
      <ToolbarButton
        onClick={() => editor.chain().focus().setHorizontalRule().run()}
        title="Horizontal Rule"
      >
        <Minus className="w-4 h-4" />
      </ToolbarButton>

      <ToolbarDivider />

      {/* Link, Task List, Table, Image */}
      <ToolbarButton
        onClick={handleLinkToggle}
        isActive={state.isLink}
        title={state.isLink ? 'Remove Link (Cmd+K)' : 'Add Link (Cmd+K)'}
      >
        <Link2 className="w-4 h-4" />
      </ToolbarButton>
      <ToolbarButton
        onClick={() => editor.chain().focus().toggleTaskList().run()}
        isActive={state.isTaskList}
        title="Task List"
      >
        <ListTodo className="w-4 h-4" />
      </ToolbarButton>
      <ToolbarButton
        onClick={() => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()}
        title="Insert Table"
      >
        <Table className="w-4 h-4" />
      </ToolbarButton>
      <ToolbarButton
        onClick={() => imageInputRef.current?.click()}
        title="Insert Image"
      >
        <ImagePlus className="w-4 h-4" />
      </ToolbarButton>
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handleImageInsert}
      />

      <ToolbarDivider />

      {/* Clear formatting — clearNodes resets blocks to paragraphs, unsetAllMarks removes inline marks */}
      <ToolbarButton
        onClick={() => editor.chain().focus().clearNodes().unsetAllMarks().run()}
        title="Clear Formatting"
      >
        <RemoveFormatting className="w-4 h-4" />
      </ToolbarButton>
    </div>
    {showLinkInput && (
      <LinkInput
        defaultValue={state.linkHref || 'https://'}
        onSubmit={handleLinkSubmit}
        onCancel={handleLinkCancel}
      />
    )}
    </>
  )
}
