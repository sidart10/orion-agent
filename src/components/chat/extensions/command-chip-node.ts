/**
 * CommandChipNode — Tiptap Inline Atomic Node
 *
 * Renders a gold command chip inside the editor content.
 * atom: true means Backspace deletes the entire chip (native Tiptap behavior).
 */

import { Node, mergeAttributes } from '@tiptap/core'

export interface CommandChipNodeOptions {
  HTMLAttributes: Record<string, unknown>
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    commandChip: {
      insertCommandChip: (label: string) => ReturnType
    }
  }
}

export const CommandChipNode = Node.create<CommandChipNodeOptions>({
  name: 'commandChip',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  draggable: false,

  addOptions() {
    return { HTMLAttributes: {} }
  },

  addAttributes() {
    return {
      label: { default: '' },
    }
  },

  parseHTML() {
    return [{ tag: 'span[data-command-chip]' }]
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'span',
      mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, {
        'data-command-chip': '',
        'data-testid': 'command-chip',
        class: [
          'inline-flex items-center',
          'bg-orion-gold/20 text-orion-gold',
          'text-[12.5px] font-medium',
          'px-2.5 py-0.5 mx-0.5',
          'border border-orion-gold/30',
          'tracking-[0.01em]',
          'select-none',
        ].join(' '),
      }),
      HTMLAttributes.label,
    ]
  },

  addCommands() {
    return {
      insertCommandChip:
        (label: string) =>
        ({ commands }) =>
          commands.insertContent({
            type: this.name,
            attrs: { label: label.startsWith('/') ? label.slice(1) : label },
          }),
    }
  },
})
