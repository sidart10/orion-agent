/**
 * Tests for useCanvasSelection hook
 *
 * Verifies buildChatPayload() output for each selection type,
 * and that actions are derived correctly from store state.
 */

import { describe, it, expect, beforeEach } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useCanvasSelection } from '@/hooks/useCanvasSelection'
import { useCanvasStore } from '@/stores/canvasStore'
import type {
  TextSelection,
  ImageRegionSelection,
  SpreadsheetSelection,
  SelectionRect,
} from '@/types/canvas-selection'

const defaultRect: SelectionRect = { x: 0, y: 0, width: 100, height: 20 }

describe('useCanvasSelection', () => {
  beforeEach(() => {
    useCanvasStore.setState({
      selection: null,
      selectionRect: null,
    })
  })

  describe('buildChatPayload', () => {
    it('returns null when no selection exists', () => {
      const { result } = renderHook(() => useCanvasSelection())
      expect(result.current.buildChatPayload()).toBeNull()
    })

    it('wraps code-mode text selection in code fences', () => {
      const sel: TextSelection = {
        type: 'text',
        text: 'const x = 42',
        sourceMode: 'code',
      }
      useCanvasStore.setState({ selection: sel, selectionRect: defaultRect })

      const { result } = renderHook(() => useCanvasSelection())
      const payload = result.current.buildChatPayload()

      expect(payload).not.toBeNull()
      expect(payload!.message).toBe('[Selected Code]\n```\nconst x = 42\n```')
      expect(payload!.contentBlocks).toBeUndefined()
    })

    it('formats document-mode text selection with plain prefix', () => {
      const sel: TextSelection = {
        type: 'text',
        text: 'Hello world',
        sourceMode: 'document',
      }
      useCanvasStore.setState({ selection: sel, selectionRect: defaultRect })

      const { result } = renderHook(() => useCanvasSelection())
      const payload = result.current.buildChatPayload()

      expect(payload).not.toBeNull()
      expect(payload!.message).toBe('[Selected Text]\nHello world')
      expect(payload!.contentBlocks).toBeUndefined()
    })

    it('formats pdf-mode text selection with PDF prefix', () => {
      const sel: TextSelection = {
        type: 'text',
        text: 'PDF paragraph content',
        sourceMode: 'pdf',
      }
      useCanvasStore.setState({ selection: sel, selectionRect: defaultRect })

      const { result } = renderHook(() => useCanvasSelection())
      const payload = result.current.buildChatPayload()

      expect(payload).not.toBeNull()
      expect(payload!.message).toBe('[Selected from PDF]\nPDF paragraph content')
      expect(payload!.contentBlocks).toBeUndefined()
    })

    it('returns message + ImageBlockParam content block for image region with croppedBase64', () => {
      const sel: ImageRegionSelection = {
        type: 'image-region',
        imagePath: '/path/to/photo.png',
        region: { x: 10, y: 20, width: 100, height: 50 },
        croppedBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAUA',
        mimeType: 'image/png',
      }
      useCanvasStore.setState({ selection: sel, selectionRect: defaultRect })

      const { result } = renderHook(() => useCanvasSelection())
      const payload = result.current.buildChatPayload()

      expect(payload).not.toBeNull()
      expect(payload!.message).toBe('[Selected image region from canvas]')
      expect(payload!.contentBlocks).toBeDefined()
      expect(payload!.contentBlocks).toHaveLength(1)

      const block = payload!.contentBlocks![0]
      expect(block.type).toBe('image')
      if (block.type === 'image') {
        expect(block.source.type).toBe('base64')
        if (block.source.type === 'base64') {
          expect(block.source.media_type).toBe('image/png')
          expect(block.source.data).toBe('iVBORw0KGgoAAAANSUhEUgAAAAUA')
        }
      }
    })

    it('returns message only (no contentBlocks) for image region without croppedBase64', () => {
      const sel: ImageRegionSelection = {
        type: 'image-region',
        imagePath: '/path/to/photo.png',
        region: { x: 10, y: 20, width: 100, height: 50 },
        // No croppedBase64 or mimeType
      }
      useCanvasStore.setState({ selection: sel, selectionRect: defaultRect })

      const { result } = renderHook(() => useCanvasSelection())
      const payload = result.current.buildChatPayload()

      expect(payload).not.toBeNull()
      expect(payload!.message).toBe('[Selected image region from canvas]')
      expect(payload!.contentBlocks).toBeUndefined()
    })

    it('formats spreadsheet selection with range label', () => {
      const sel: SpreadsheetSelection = {
        type: 'spreadsheet',
        rangeLabel: 'A1:C3',
        text: 'Name\tAge\tCity\nAlice\t30\tNYC',
        rows: [{ Name: 'Alice', Age: '30', City: 'NYC' }],
        headers: ['Name', 'Age', 'City'],
      }
      useCanvasStore.setState({ selection: sel, selectionRect: defaultRect })

      const { result } = renderHook(() => useCanvasSelection())
      const payload = result.current.buildChatPayload()

      expect(payload).not.toBeNull()
      expect(payload!.message).toBe('[Selected cells: A1:C3]\nName\tAge\tCity\nAlice\t30\tNYC')
      expect(payload!.contentBlocks).toBeUndefined()
    })

  })

  describe('actions', () => {
    it('returns null when no selection exists', () => {
      const { result } = renderHook(() => useCanvasSelection())
      expect(result.current.actions).toBeNull()
    })

    it('returns correct actions for text selection', () => {
      const sel: TextSelection = {
        type: 'text',
        text: 'Hello',
        sourceMode: 'document',
      }
      useCanvasStore.setState({ selection: sel, selectionRect: defaultRect })

      const { result } = renderHook(() => useCanvasSelection())
      expect(result.current.actions).toEqual({
        sendToChat: true,
        copy: true,
        editWithAI: false,
        formatText: true,
      })
    })

    it('returns correct actions for image-region selection', () => {
      const sel: ImageRegionSelection = {
        type: 'image-region',
        imagePath: '/path/to/image.png',
        region: { x: 0, y: 0, width: 50, height: 50 },
      }
      useCanvasStore.setState({ selection: sel, selectionRect: defaultRect })

      const { result } = renderHook(() => useCanvasSelection())
      expect(result.current.actions).toEqual({
        sendToChat: true,
        copy: true,
        editWithAI: true,
        formatText: false,
      })
    })
  })
})
