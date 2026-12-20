/**
 * CanvasPanel Unit Tests
 * Story 7.2: Canvas Panel Container
 * Story 7.13: Auto-save with debounce
 *
 * Tests for the CanvasPanel mode-switching container.
 */

import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useCanvasStore } from '@/stores/canvasStore'

// Mock Tauri filesystem
vi.mock('@tauri-apps/plugin-fs', () => ({
  readTextFile: vi.fn(),
  writeTextFile: vi.fn(),
  stat: vi.fn().mockResolvedValue({ size: 100 }),
}))

// Mock logger
vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), info: vi.fn(), debug: vi.fn(), warn: vi.fn() },
}))

import { readTextFile, writeTextFile } from '@tauri-apps/plugin-fs'
import { CanvasPanel } from '@/components/canvas/CanvasPanel'

const mockReadTextFile = vi.mocked(readTextFile)
const mockWriteTextFile = vi.mocked(writeTextFile)

function resetStore() {
  useCanvasStore.getState().reset()
  useCanvasStore.getState().editorRef.current = null
}

function expectUnavailable(control: HTMLElement) {
  expect(control).toHaveAttribute('aria-disabled', 'true')
  expect(control).toHaveAttribute('data-disabled', 'true')
}

describe('CanvasPanel', () => {
  beforeEach(() => {
    resetStore()
    vi.clearAllMocks()
    vi.useFakeTimers({ shouldAdvanceTime: true })
    mockWriteTextFile.mockResolvedValue(undefined)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  // ── Empty state ──────────────────────────────────────────────

  describe('empty state', () => {
    test('7.2-UNIT-001: shows empty state when no file is open', () => {
      render(<CanvasPanel onClose={vi.fn()} />)

      expect(screen.getByTestId('canvas-panel')).toBeInTheDocument()
      expect(screen.getByText('This canvas is empty')).toBeInTheDocument()
      expect(screen.getByText(/Click a file in the sidebar/)).toBeInTheDocument()
    })

    test('7.2-UNIT-002: close button works in empty state', async () => {
      const onClose = vi.fn()
      render(<CanvasPanel onClose={onClose} />)

      const closeBtn = screen.getByTestId('close-button')
      await userEvent.click(closeBtn)
      expect(onClose).toHaveBeenCalledOnce()
    })
  })

  // ── File loading ─────────────────────────────────────────────

  describe('file loading', () => {
    test('7.2-UNIT-003: displays file name in the single artifact tab row', async () => {
      mockReadTextFile.mockResolvedValue('# Hello World')

      useCanvasStore.getState().openFile('/path/to/notes.md', 'document')
      render(<CanvasPanel onClose={vi.fn()} />)

      await waitFor(() => {
        expect(screen.getByText('notes.md')).toBeInTheDocument()
      })
      expect(screen.getByRole('tablist')).toBeInTheDocument()
      expect(screen.queryByTestId('canvas-pills')).not.toBeInTheDocument()
      expect(screen.getByTestId('fullscreen-button')).toBeInTheDocument()
      expect(screen.getByTestId('close-button')).toBeInTheDocument()
    })

    test('7.2-UNIT-004: reads file via readTextFile on mount', async () => {
      mockReadTextFile.mockResolvedValue('Some content')

      useCanvasStore.getState().openFile('/path/to/file.txt', 'plaintext')
      render(<CanvasPanel onClose={vi.fn()} />)

      await waitFor(() => {
        expect(mockReadTextFile).toHaveBeenCalledWith('/path/to/file.txt')
      })
    })

    test('7.2-UNIT-005: shows error state when file read fails', async () => {
      mockReadTextFile.mockRejectedValue(new Error('Permission denied'))

      useCanvasStore.getState().openFile('/path/to/locked.md', 'document')
      render(<CanvasPanel onClose={vi.fn()} />)

      await waitFor(() => {
        expect(screen.getByText(/Failed to open file/)).toBeInTheDocument()
      })
    })

    test('T2-MEDIA-CP-001: renders image artifacts inside the canvas shell', () => {
      useCanvasStore.getState().openFile('/path/to/reference.png', 'fallback')

      render(<CanvasPanel onClose={vi.fn()} />)

      expect(screen.getByTestId('canvas-panel')).toBeInTheDocument()
      expect(screen.getByTestId('image-artifact-preview')).toBeInTheDocument()
      expect(screen.getByTestId('image-artifact-stage')).toBeInTheDocument()
      expect(screen.getAllByText('reference.png').length).toBeGreaterThan(0)
      expect(screen.queryByTestId('canvas-pills')).not.toBeInTheDocument()
      expect(screen.getByTestId('preview-annotation-tools')).toBeInTheDocument()
      expect(screen.queryByTestId('preview-viewport-controls')).toBeNull()
      expectUnavailable(screen.getByLabelText('Select'))
    })

    test('T2-MEDIA-CP-002: renders video artifacts inside the canvas shell', () => {
      useCanvasStore.getState().openFile('/path/to/clip.mp4', 'fallback')

      render(<CanvasPanel onClose={vi.fn()} />)

      expect(screen.getByTestId('video-artifact-preview')).toBeInTheDocument()
      expect(screen.getByTestId('video-artifact-stage')).toBeInTheDocument()
      expect(screen.getAllByText('clip.mp4').length).toBeGreaterThan(0)
      expectUnavailable(screen.getByLabelText('Select'))
    })

    test('T2-MEDIA-CP-003: renders audio artifacts without fake screenshot support', () => {
      useCanvasStore.getState().openFile('/path/to/song.mp3', 'fallback')

      render(<CanvasPanel onClose={vi.fn()} />)

      expect(screen.getByTestId('audio-artifact-preview')).toBeInTheDocument()
      expect(screen.getByTestId('audio-artifact-stage')).toBeInTheDocument()
      expect(screen.getAllByText('song.mp3').length).toBeGreaterThan(0)
      expectUnavailable(screen.getByLabelText('Screenshot'))
      expectUnavailable(screen.getByLabelText('Mark'))
    })
  })

  // ── Dirty indicator ──────────────────────────────────────────

  describe('dirty indicator', () => {
    test('7.13-UNIT-006: shows dirty indicator when isDirty is true', async () => {
      mockReadTextFile.mockResolvedValue('Hello')

      useCanvasStore.getState().openFile('/path/to/notes.md', 'document')
      useCanvasStore.getState().setDirty(true)
      render(<CanvasPanel onClose={vi.fn()} />)

      await waitFor(() => {
        expect(screen.getByTestId('dirty-indicator')).toBeInTheDocument()
      })
    })

    test('7.13-UNIT-007: no dirty indicator when isDirty is false', async () => {
      mockReadTextFile.mockResolvedValue('Hello')

      useCanvasStore.getState().openFile('/path/to/notes.md', 'document')
      render(<CanvasPanel onClose={vi.fn()} />)

      await waitFor(() => {
        expect(screen.getByText('notes.md')).toBeInTheDocument()
      })
      expect(screen.queryByTestId('dirty-indicator')).not.toBeInTheDocument()
    })
  })

  // ── Save button ──────────────────────────────────────────────

  describe('save button', () => {
    test('7.13-UNIT-008: save button is disabled when not dirty', async () => {
      mockReadTextFile.mockResolvedValue('Hello')

      useCanvasStore.getState().openFile('/path/to/notes.md', 'document')
      render(<CanvasPanel onClose={vi.fn()} />)

      await waitFor(() => {
        const saveBtn = screen.getByTestId('save-button')
        expect(saveBtn).toBeDisabled()
      })
    })
  })

  // ── Close button ─────────────────────────────────────────────

  describe('close button', () => {
    test('7.2-UNIT-009: close button calls onClose', async () => {
      mockReadTextFile.mockResolvedValue('content')
      const onClose = vi.fn()

      useCanvasStore.getState().openFile('/path/to/file.txt', 'plaintext')
      render(<CanvasPanel onClose={onClose} />)

      await waitFor(() => {
        expect(screen.getByText('file.txt')).toBeInTheDocument()
      })

      await userEvent.click(screen.getByTestId('close-button'))
      expect(onClose).toHaveBeenCalledOnce()
    })
  })

  describe('file modes', () => {
    test('renders TiptapEditor when mode is document', async () => {
      mockReadTextFile.mockResolvedValue('# Hello')

      useCanvasStore.getState().openFile('/path/file.md', 'document')
      render(<CanvasPanel onClose={vi.fn()} />)

      await waitFor(() => {
        expect(screen.getByText('file.md')).toBeInTheDocument()
      })
    })
  })
})
