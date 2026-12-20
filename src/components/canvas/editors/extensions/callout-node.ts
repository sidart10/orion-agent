/**
 * CalloutExtension — Tiptap Node
 *
 * A block-level callout with info/warning variants.
 * Rendered as a <div> with colored left border using Orion design tokens.
 */

import { Node, mergeAttributes } from '@tiptap/core'

export type CalloutType = 'info' | 'warning'

const CALLOUT_STYLES: Record<CalloutType, string> = {
  info: 'border-l-4 border-l-orion-info bg-orion-info/10 p-4 my-2',
  warning: 'border-l-4 border-l-orion-warning bg-orion-warning/10 p-4 my-2',
}

export interface CalloutOptions {
  HTMLAttributes: Record<string, unknown>
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    callout: {
      setCallout: (attrs?: { type?: CalloutType }) => ReturnType
    }
  }
}

export const CalloutExtension = Node.create<CalloutOptions>({
  name: 'callout',
  group: 'block',
  content: 'block+',

  addOptions() {
    return { HTMLAttributes: {} }
  },

  addAttributes() {
    return {
      type: { default: 'info' as CalloutType },
    }
  },

  parseHTML() {
    return [{ tag: 'div[data-callout-type]' }]
  },

  renderHTML({ node, HTMLAttributes }) {
    const calloutType = (node.attrs.type as CalloutType) || 'info'
    return [
      'div',
      mergeAttributes(this.options.HTMLAttributes, HTMLAttributes, {
        'data-callout-type': calloutType,
        class: CALLOUT_STYLES[calloutType],
      }),
      0,
    ]
  },

  addCommands() {
    return {
      setCallout:
        (attrs) =>
        ({ commands }) =>
          commands.insertContent({
            type: this.name,
            attrs: { type: attrs?.type ?? 'info' },
            content: [{ type: 'paragraph' }],
          }),
    }
  },
})
