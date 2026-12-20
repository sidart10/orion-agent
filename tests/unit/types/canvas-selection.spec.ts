/**
 * Tests for canvas-selection types and getActionsForSelection()
 *
 * Verifies that each selection type gets the correct set of toolbar actions.
 */

import { describe, it, expect } from 'vitest'
import { getActionsForSelection } from '@/types/canvas-selection'
import type {
  TextSelection,
  ImageRegionSelection,
  SpreadsheetSelection,
} from '@/types/canvas-selection'

describe('getActionsForSelection', () => {
  it('returns correct actions for text selection in document mode', () => {
    const sel: TextSelection = {
      type: 'text',
      text: 'Hello world',
      sourceMode: 'document',
    }
    const actions = getActionsForSelection(sel)

    expect(actions).toEqual({
      sendToChat: true,
      copy: true,
      editWithAI: false,
      formatText: true,
    })
  })

  it('returns correct actions for text selection in code mode', () => {
    const sel: TextSelection = {
      type: 'text',
      text: 'const x = 42',
      sourceMode: 'code',
    }
    const actions = getActionsForSelection(sel)

    expect(actions).toEqual({
      sendToChat: true,
      copy: true,
      editWithAI: false,
      formatText: false,
    })
  })

  it('returns correct actions for text selection in pdf mode', () => {
    const sel: TextSelection = {
      type: 'text',
      text: 'PDF paragraph content',
      sourceMode: 'pdf',
    }
    const actions = getActionsForSelection(sel)

    expect(actions).toEqual({
      sendToChat: true,
      copy: true,
      editWithAI: false,
      formatText: false,
    })
  })

  it('returns correct actions for image-region selection', () => {
    const sel: ImageRegionSelection = {
      type: 'image-region',
      imagePath: '/path/to/image.png',
      region: { x: 10, y: 20, width: 100, height: 50 },
      croppedBase64: 'abc123',
      mimeType: 'image/png',
    }
    const actions = getActionsForSelection(sel)

    expect(actions).toEqual({
      sendToChat: true,
      copy: true,
      editWithAI: true,
      formatText: false,
    })
  })

  it('returns correct actions for spreadsheet selection', () => {
    const sel: SpreadsheetSelection = {
      type: 'spreadsheet',
      rangeLabel: 'A1:C3',
      text: 'a\tb\tc\n1\t2\t3',
      rows: [{ a: '1', b: '2', c: '3' }],
      headers: ['a', 'b', 'c'],
    }
    const actions = getActionsForSelection(sel)

    expect(actions).toEqual({
      sendToChat: true,
      copy: true,
      editWithAI: false,
      formatText: false,
    })
  })

})
