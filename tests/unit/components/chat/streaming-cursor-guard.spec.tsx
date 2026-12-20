/**
 * Streaming Cursor Content Guard Tests
 *
 * Problem: When the first text chunk is an empty string, the streaming cursor
 * (gold pulsing square) renders alone without any text, creating a visual
 * artifact — a lone cursor with no content next to it.
 *
 * Fix: Add `segment.item.content.length > 0` guard to the cursor render condition.
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { AgentMessage } from '@/components/chat/AgentMessage'

// Shallow mock CopyButton
vi.mock('@/components/chat/CopyButton', () => ({
  CopyButton: ({ text, hidden }: { text: string; hidden?: boolean }) => (
    hidden ? null : <button data-testid="copy-button" data-text={text} />
  ),
}))

vi.mock('@/stores/canvasStore', () => ({
  useCanvasStore: vi.fn((selector: any) => selector({ openFile: vi.fn() })),
}))

vi.mock('@tauri-apps/api/path', () => ({
  homeDir: vi.fn().mockResolvedValue('/Users/test'),
}))

vi.mock('@/lib/canvas', () => ({
  getCanvasModeOrFallback: vi.fn().mockReturnValue('document'),
  getExtension: vi.fn().mockReturnValue('md'),
}))

vi.mock('@/lib/logger', () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  },
}))

describe('Streaming Cursor Content Guard (Phase 1, Step 1.4)', () => {
  const createTextItem = (id: string, content: string, isPartial = false) => ({
    id,
    type: 'text' as const,
    content,
    isPartial,
    timestamp: Date.now(),
  })

  it('CURSOR-GUARD-001: does NOT show streaming cursor when content is empty string', () => {
    const stream = [createTextItem('1', '', true)]
    render(<AgentMessage content="" activityStream={stream} isStreaming={true} />)

    // Cursor should NOT render when content is empty
    expect(screen.queryByTestId('streaming-cursor')).not.toBeInTheDocument()
  })

  it('CURSOR-GUARD-002: shows streaming cursor on partial text with content', () => {
    const stream = [createTextItem('1', 'Working on it...', true)]
    render(<AgentMessage content="" activityStream={stream} isStreaming={true} />)

    // Partial text streams in with exactly one beam on its tail
    expect(screen.getAllByTestId('streaming-cursor')).toHaveLength(1)
    expect(screen.getByTestId('inline-text-bubble')).toHaveTextContent('Working on it...')
  })

  it('CURSOR-GUARD-003: does NOT show streaming cursor when isPartial is false', () => {
    const stream = [createTextItem('1', 'Complete text', false)]
    render(<AgentMessage content="" activityStream={stream} />)

    // Cursor should NOT render when text is not partial
    expect(screen.queryByTestId('streaming-cursor')).not.toBeInTheDocument()
  })

  it('CURSOR-GUARD-004: empty partial text renders nothing; partial with content gets one cursor', () => {
    const stream = [
      createTextItem('1', '', true),      // empty partial - skipped
      createTextItem('2', 'Hello', true),  // partial with content - rendered
    ]
    render(<AgentMessage content="" activityStream={stream} isStreaming={true} />)

    expect(screen.getAllByTestId('streaming-cursor')).toHaveLength(1)
    expect(screen.getAllByTestId('inline-text-bubble')).toHaveLength(1)
  })
})
