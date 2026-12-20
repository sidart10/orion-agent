/**
 * LinkShortcut Tiptap Extension
 * Wires Mod-k (Cmd+K on Mac, Ctrl+K on Windows) to toggle link input.
 *
 * Dispatches a custom DOM event that EditorToolbar listens for.
 * The toolbar handler decides whether to add or remove a link,
 * keeping link toggle logic in a single place.
 */

import { Extension } from '@tiptap/core'

export const LinkShortcut = Extension.create({
  name: 'linkShortcut',

  addKeyboardShortcuts() {
    return {
      'Mod-k': () => {
        const event = new CustomEvent('tiptap:link-shortcut')
        document.dispatchEvent(event)
        return true
      },
    }
  },
})
