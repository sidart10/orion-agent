/**
 * QueuedMessageBubble Component Tests
 * Phase 4: Inline Ghost Bubbles UI (Option B)
 *
 * Tests that queued messages render as dimmed/ghost bubbles inline
 * in the message stream, matching UserMessage layout but with
 * dashed border and reduced opacity.
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { QueuedMessageBubble } from '@/components/chat/QueuedMessageBubble'
import type { ContentBlockParam } from '@/lib/sdk/content-blocks'

vi.mock('@/components/chat/LazyMessageAttachments', () => ({
  LazyMessageAttachments: ({
    contentBlocks,
    filenames,
  }: {
    contentBlocks: unknown[]
    filenames?: string[]
  }) => (
    <div
      data-testid="lazy-attachments"
      data-count={contentBlocks.length}
      data-filenames={filenames?.join(',') ?? ''}
    />
  ),
}))

const IMAGE_BLOCK: ContentBlockParam = {
  type: 'image',
  source: {
    type: 'base64',
    media_type: 'image/png',
    data: 'abc',
  },
}

function visualAnnotationMessage() {
  return `[Queued visual annotation]
<visual_annotation>${JSON.stringify({
  version: 1,
  kind: 'orion.visualAnnotation',
  surface: { kind: 'htmlpreview', tabId: 'tab-1', filePath: '/tmp/demo.html' },
  viewportMode: 'desktop',
  markKind: 'selector',
  intent: 'queue',
  geometry: { viewportRect: { x: 62, y: 240, width: 120, height: 80, unit: 'px' } },
  screenshot: {
    ref: '/tmp/selection.png',
    mimeType: 'image/png',
    width: 770,
    height: 628,
    captureStatus: 'captured',
  },
  createdAt: '2026-06-21T03:25:05.066Z',
})}</visual_annotation>`
}

describe('QueuedMessageBubble', () => {
  const mockMessage = {
    id: 'queued_123',
    content: 'Test queued message',
    timestamp: Date.now(),
  }

  it('renders queued message content', () => {
    render(<QueuedMessageBubble message={mockMessage} position={1} onRemove={vi.fn()} />)
    expect(screen.getByText('Test queued message')).toBeInTheDocument()
  })

  it('shows queue position', () => {
    render(<QueuedMessageBubble message={mockMessage} position={2} onRemove={vi.fn()} />)
    expect(screen.getByText('#2 in queue')).toBeInTheDocument()
  })

  it('calls onRemove when remove button clicked', () => {
    const onRemove = vi.fn()
    render(<QueuedMessageBubble message={mockMessage} position={1} onRemove={onRemove} />)
    fireEvent.click(screen.getByTestId('queued-remove-queued_123'))
    expect(onRemove).toHaveBeenCalledWith('queued_123')
  })

  it('shows error state with amber styling and retry text', () => {
    render(<QueuedMessageBubble message={mockMessage} position={1} onRemove={vi.fn()} isErrorState />)
    expect(screen.getByText('Will send on retry')).toBeInTheDocument()
    // Should NOT show "#1 in queue" when in error state
    expect(screen.queryByText('#1 in queue')).not.toBeInTheDocument()
  })

  it('shows attachment count when contentBlocks present', () => {
    const msgWithBlocks = {
      ...mockMessage,
      contentBlocks: [{ type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png', data: 'abc' } }],
    }
    render(<QueuedMessageBubble message={msgWithBlocks} position={1} onRemove={vi.fn()} />)
    expect(screen.getByText('1 attachment')).toBeInTheDocument()
  })

  it('shows plural attachment count for multiple blocks', () => {
    const msgWithBlocks = {
      ...mockMessage,
      contentBlocks: [
        { type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/png', data: 'abc' } },
        { type: 'image' as const, source: { type: 'base64' as const, media_type: 'image/jpeg', data: 'def' } },
      ],
    }
    render(<QueuedMessageBubble message={msgWithBlocks} position={1} onRemove={vi.fn()} />)
    expect(screen.getByText('2 attachments')).toBeInTheDocument()
  })

  it('renders queued visual annotations as an image preview instead of raw JSON', () => {
    const message = {
      ...mockMessage,
      content: visualAnnotationMessage(),
      contentBlocks: [IMAGE_BLOCK],
    }

    render(<QueuedMessageBubble message={message} position={1} onRemove={vi.fn()} />)

    expect(screen.getByTestId('visual-annotation-preview')).toBeInTheDocument()
    expect(screen.getByTestId('visual-annotation-selected-image')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Selected area' })).toHaveAttribute(
      'src',
      'data:image/png;base64,abc',
    )
    expect(screen.queryByTestId('lazy-attachments')).not.toBeInTheDocument()
    expect(screen.getByText('selection.png')).toBeInTheDocument()
    expect(screen.getByText('Queued visual annotation')).toBeInTheDocument()
    expect(screen.getByText('Selected area - HTML preview - Desktop - 770 x 628')).toBeInTheDocument()
    expect(screen.queryByText(/<visual_annotation>/)).not.toBeInTheDocument()
    expect(screen.queryByText(/orion\.visualAnnotation/)).not.toBeInTheDocument()
    expect(screen.queryByText('1 attachment')).not.toBeInTheDocument()
  })

  it('renders with dimmed opacity', () => {
    const { container } = render(<QueuedMessageBubble message={mockMessage} position={1} onRemove={vi.fn()} />)
    const bubble = container.querySelector('[class*="opacity-50"]')
    expect(bubble).toBeTruthy()
  })

  it('renders with dashed border', () => {
    const { container } = render(<QueuedMessageBubble message={mockMessage} position={1} onRemove={vi.fn()} />)
    const bubble = container.querySelector('[class*="border-dashed"]')
    expect(bubble).toBeTruthy()
  })

  it('renders right-aligned like UserMessage', () => {
    render(<QueuedMessageBubble message={mockMessage} position={1} onRemove={vi.fn()} />)
    const article = screen.getByTestId('queued-message-queued_123')
    expect(article).toHaveClass('flex', 'justify-end')
  })

  it('has accessible remove button with message preview', () => {
    render(<QueuedMessageBubble message={mockMessage} position={1} onRemove={vi.fn()} />)
    const removeBtn = screen.getByTestId('queued-remove-queued_123')
    expect(removeBtn).toHaveAttribute('aria-label', 'Remove queued message: Test queued message')
  })

  it('does not show attachment indicator when no contentBlocks', () => {
    render(<QueuedMessageBubble message={mockMessage} position={1} onRemove={vi.fn()} />)
    expect(screen.queryByText(/attachment/)).not.toBeInTheDocument()
  })

  it('uses warning border in error state instead of muted', () => {
    const { container } = render(
      <QueuedMessageBubble message={mockMessage} position={1} onRemove={vi.fn()} isErrorState />
    )
    // Error state uses the orion-warning token border, not the muted default
    expect(container.querySelector('[class*="border-orion-warning"]')).toBeTruthy()
    expect(container.querySelector('[class*="border-orion-fg-muted"]')).toBeFalsy()
  })

  it('uses muted border in default (non-error) state', () => {
    const { container } = render(
      <QueuedMessageBubble message={mockMessage} position={1} onRemove={vi.fn()} />
    )
    expect(container.querySelector('[class*="border-orion-fg-muted"]')).toBeTruthy()
    expect(container.querySelector('[class*="border-orion-warning"]')).toBeFalsy()
  })
})
