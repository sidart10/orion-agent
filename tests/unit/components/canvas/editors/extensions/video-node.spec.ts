/**
 * OrionVideo Tiptap Node Extension — Unit Tests
 * Story 1.8: Custom video node for embedding <video> elements
 *
 * Tests the Node.create() extension object directly (no editor rendering needed).
 */

import { describe, test, expect } from 'vitest'
import { OrionVideo } from '@/components/canvas/editors/extensions/video-node'

describe('Story 1.8: OrionVideo Node', () => {
  test('1.8-UNIT-001: OrionVideo node has correct name', () => {
    expect(OrionVideo.name).toBe('video')
  })

  test('1.8-UNIT-002: OrionVideo is block-level atom', () => {
    expect(OrionVideo.config.group).toBe('block')
    expect(OrionVideo.config.atom).toBe(true)
  })

  test('1.8-UNIT-003: OrionVideo is selectable and draggable', () => {
    expect(OrionVideo.config.selectable).toBe(true)
    expect(OrionVideo.config.draggable).toBe(true)
  })

  test('1.8-UNIT-004: OrionVideo has src, poster, and controls attributes', () => {
    // addAttributes returns a function that produces the attribute schema
    const addAttributes = OrionVideo.config.addAttributes
    expect(addAttributes).toBeDefined()

    // Call it with a mock context to get the schema
    const attrs = typeof addAttributes === 'function'
      ? addAttributes.call(OrionVideo as any)
      : addAttributes

    expect(attrs).toHaveProperty('src')
    expect(attrs).toHaveProperty('poster')
    expect(attrs).toHaveProperty('controls')

    // Default values
    expect((attrs as Record<string, any>).src.default).toBeNull()
    expect((attrs as Record<string, any>).poster.default).toBeNull()
    expect((attrs as Record<string, any>).controls.default).toBe(true)
  })

  test('1.8-UNIT-005: OrionVideo parseHTML matches video tags', () => {
    const parseHTML = OrionVideo.config.parseHTML
    expect(parseHTML).toBeDefined()

    const rules = typeof parseHTML === 'function'
      ? parseHTML.call(OrionVideo as any)
      : parseHTML

    expect(rules).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ tag: 'video' }),
      ])
    )
  })

  test('1.8-UNIT-006: OrionVideo renderHTML produces video element', () => {
    const renderHTML = OrionVideo.config.renderHTML
    expect(renderHTML).toBeDefined()

    const result = typeof renderHTML === 'function'
      ? renderHTML.call(OrionVideo as any, {
          HTMLAttributes: { src: 'test.mp4', controls: true },
          node: {} as never,
        })
      : null

    // Tiptap renderHTML returns ['tagName', attributes] or ['tagName', mergedAttrs]
    expect(result).toBeDefined()
    expect((result as any)[0]).toBe('video')
    // Second element should be the merged attributes object
    expect((result as any)[1]).toHaveProperty('src', 'test.mp4')
    expect((result as any)[1]).toHaveProperty('controls', true)
  })

  test('1.8-UNIT-007: OrionVideo adds setVideo command', () => {
    const addCommands = OrionVideo.config.addCommands
    expect(addCommands).toBeDefined()

    const commands = typeof addCommands === 'function'
      ? addCommands.call(OrionVideo as any)
      : addCommands

    expect(commands).toHaveProperty('setVideo')
    expect(typeof commands!.setVideo).toBe('function')
  })
})
