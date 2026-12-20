/**
 * SlashCommands — Tiptap Extension
 *
 * Provides a '/' command menu using @tiptap/suggestion.
 * 13 block types: H1-H6, Paragraph, Bullet List, Ordered List,
 * Task List, Code Block, Blockquote, Callout.
 */

import { Extension } from '@tiptap/core'
import { type Editor } from '@tiptap/core'
import { PluginKey } from '@tiptap/pm/state'
import Suggestion, { type SuggestionOptions } from '@tiptap/suggestion'
import { createRoot, type Root } from 'react-dom/client'
import { createElement } from 'react'

import {
  SlashCommandMenu,
  type SlashCommandItem,
  type SlashCommandMenuRef,
} from '../SlashCommandMenu'

// ─── Command Definitions ─────────────────────────────────────

export interface SlashCommand {
  title: string
  description: string
  icon: string
  searchTerms: string[]
  action: (editor: Editor) => void
}

const SLASH_COMMANDS: SlashCommand[] = [
  {
    title: 'Heading 1',
    description: 'Large section heading',
    icon: 'H1',
    searchTerms: ['h1', 'heading', 'title', 'large'],
    action: (editor) => {
      editor.chain().focus().toggleHeading({ level: 1 }).run()
    },
  },
  {
    title: 'Heading 2',
    description: 'Medium section heading',
    icon: 'H2',
    searchTerms: ['h2', 'heading', 'subtitle', 'medium'],
    action: (editor) => {
      editor.chain().focus().toggleHeading({ level: 2 }).run()
    },
  },
  {
    title: 'Heading 3',
    description: 'Small section heading',
    icon: 'H3',
    searchTerms: ['h3', 'heading', 'small'],
    action: (editor) => {
      editor.chain().focus().toggleHeading({ level: 3 }).run()
    },
  },
  {
    title: 'Heading 4',
    description: 'Subsection heading',
    icon: 'H4',
    searchTerms: ['h4', 'heading', 'subsection'],
    action: (editor) => {
      editor.chain().focus().toggleHeading({ level: 4 }).run()
    },
  },
  {
    title: 'Heading 5',
    description: 'Minor heading',
    icon: 'H5',
    searchTerms: ['h5', 'heading', 'minor'],
    action: (editor) => {
      editor.chain().focus().toggleHeading({ level: 5 }).run()
    },
  },
  {
    title: 'Heading 6',
    description: 'Smallest heading',
    icon: 'H6',
    searchTerms: ['h6', 'heading', 'smallest'],
    action: (editor) => {
      editor.chain().focus().toggleHeading({ level: 6 }).run()
    },
  },
  {
    title: 'Paragraph',
    description: 'Plain text block',
    icon: '\u00B6',
    searchTerms: ['paragraph', 'text', 'plain', 'body'],
    action: (editor) => {
      editor.chain().focus().setParagraph().run()
    },
  },
  {
    title: 'Bullet List',
    description: 'Unordered list with bullets',
    icon: '\u2022',
    searchTerms: ['bullet', 'list', 'unordered', 'ul'],
    action: (editor) => {
      editor.chain().focus().toggleBulletList().run()
    },
  },
  {
    title: 'Ordered List',
    description: 'Numbered list',
    icon: '1.',
    searchTerms: ['ordered', 'list', 'numbered', 'ol'],
    action: (editor) => {
      editor.chain().focus().toggleOrderedList().run()
    },
  },
  {
    title: 'Task List',
    description: 'List with checkboxes',
    icon: '\u2611',
    searchTerms: ['task', 'todo', 'checkbox', 'check'],
    action: (editor) => {
      editor.chain().focus().toggleTaskList().run()
    },
  },
  {
    title: 'Code Block',
    description: 'Block of source code',
    icon: '</>',
    searchTerms: ['code', 'codeblock', 'source', 'pre'],
    action: (editor) => {
      editor.chain().focus().toggleCodeBlock().run()
    },
  },
  {
    title: 'Blockquote',
    description: 'Indented quotation',
    icon: '\u201C',
    searchTerms: ['quote', 'blockquote', 'citation'],
    action: (editor) => {
      editor.chain().focus().toggleBlockquote().run()
    },
  },
  {
    title: 'Callout',
    description: 'Highlighted info or warning box',
    icon: '\u2139',
    searchTerms: ['callout', 'info', 'warning', 'alert', 'note'],
    action: (editor) => {
      editor.chain().focus().setCallout({ type: 'info' }).run()
    },
  },
]

// ─── Suggestion Plugin Key ──────────────────────────────────

const slashCommandPluginKey = new PluginKey('slashCommand')

// ─── Extension ──────────────────────────────────────────────

export const SlashCommands = Extension.create({
  name: 'slashCommands',

  addProseMirrorPlugins() {
    return [
      Suggestion<SlashCommand, SlashCommandItem>({
        editor: this.editor,
        char: '/',
        allowSpaces: false,
        startOfLine: false,
        pluginKey: slashCommandPluginKey,

        items: ({ query }) => {
          if (!query) return SLASH_COMMANDS
          const lower = query.toLowerCase()
          return SLASH_COMMANDS.filter(
            (cmd) =>
              cmd.title.toLowerCase().includes(lower) ||
              cmd.searchTerms.some((t) => t.includes(lower))
          )
        },

        command: ({ editor, range, props }) => {
          // Delete the '/' trigger and query text
          editor.chain().focus().deleteRange(range).run()
          // Execute the selected command's action
          props.action(editor)
        },

        render: () => {
          let popup: HTMLDivElement | null = null
          let root: Root | null = null
          let menuRef: SlashCommandMenuRef | null = null

          return {
            onStart: (props) => {
              popup = document.createElement('div')
              popup.style.position = 'absolute'
              popup.style.zIndex = '50'
              document.body.appendChild(popup)

              root = createRoot(popup)
              root.render(
                createElement(SlashCommandMenu, {
                  items: props.items,
                  command: props.command,
                  ref: (instance: SlashCommandMenuRef | null) => {
                    menuRef = instance
                  },
                })
              )

              updatePosition(popup, props.clientRect)
            },

            onUpdate: (props) => {
              if (!root || !popup) return

              root.render(
                createElement(SlashCommandMenu, {
                  items: props.items,
                  command: props.command,
                  ref: (instance: SlashCommandMenuRef | null) => {
                    menuRef = instance
                  },
                })
              )

              updatePosition(popup, props.clientRect)
            },

            onKeyDown: (props) => {
              if (props.event.key === 'Escape') {
                cleanup()
                return true
              }
              return menuRef?.onKeyDown(props) ?? false
            },

            onExit: () => {
              cleanup()
            },
          }

          function cleanup() {
            if (root) {
              root.unmount()
              root = null
            }
            if (popup) {
              popup.remove()
              popup = null
            }
            menuRef = null
          }

          function updatePosition(
            el: HTMLElement,
            clientRect: (() => DOMRect | null) | null | undefined
          ) {
            if (!clientRect) return
            const rect = clientRect()
            if (!rect) return

            el.style.left = `${rect.left}px`
            el.style.top = `${rect.bottom + 4}px`
          }
        },
      }),
    ]
  },
})
