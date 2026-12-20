/**
 * Phase 0B: JSDOM Tiptap Spike
 * Decision gate: Can userEvent.type() work on Tiptap contenteditable in JSDOM?
 */
import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEditor, EditorContent } from '@tiptap/react'
import Document from '@tiptap/extension-document'
import Paragraph from '@tiptap/extension-paragraph'
import Text from '@tiptap/extension-text'

function MinimalEditor() {
  const editor = useEditor({
    extensions: [Document, Paragraph, Text],
    immediatelyRender: false,
    editorProps: {
      attributes: { role: 'textbox', 'aria-label': 'test input' },
    },
  })
  return <EditorContent editor={editor} />
}

describe('Tiptap JSDOM Spike', () => {
  it('getByRole("textbox") finds contenteditable with role attr', async () => {
    render(<MinimalEditor />)
    // Tiptap init is async with immediatelyRender: false
    const input = await screen.findByRole('textbox', { name: 'test input' })
    expect(input).toBeInTheDocument()
  })

  it('userEvent.type() updates contenteditable text', async () => {
    const user = userEvent.setup()
    render(<MinimalEditor />)
    const input = await screen.findByRole('textbox', { name: 'test input' })
    await user.type(input, 'hello')
    expect(input).toHaveTextContent('hello')
  })
})
