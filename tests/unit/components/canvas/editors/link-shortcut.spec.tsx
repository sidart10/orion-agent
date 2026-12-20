/**
 * LinkShortcut Extension Tests
 * Tests that the Tiptap extension correctly wires Mod-k to dispatch
 * a custom DOM event that EditorToolbar listens for.
 */

import { describe, test, expect, vi, beforeEach } from 'vitest'
import { LinkShortcut } from '@/components/canvas/editors/extensions/link-shortcut'

describe('LinkShortcut extension', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('extension is named linkShortcut', () => {
    expect(LinkShortcut.name).toBe('linkShortcut')
  })

  test('registers Mod-k keyboard shortcut', () => {
    expect(LinkShortcut.config.addKeyboardShortcuts).toBeDefined()
  })

  test('Mod-k dispatches tiptap:link-shortcut custom event', () => {
    const dispatchSpy = vi.spyOn(document, 'dispatchEvent')

    // Get the shortcut handler
    const shortcuts = LinkShortcut.config.addKeyboardShortcuts!.call({} as any)
    const handler = shortcuts['Mod-k']

    // Call it
    const result = handler({} as any)

    expect(result).toBe(true)
    expect(dispatchSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'tiptap:link-shortcut' })
    )

    dispatchSpy.mockRestore()
  })
})
