/**
 * UserMessage Component Tests
 * Phase 2: Message Rendering
 *
 * Test IDs: USERMSG-UNIT-001 through USERMSG-UNIT-006
 */

import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { UserMessage } from '@/components/chat/UserMessage'
import type { ContentBlockParam } from '@/lib/sdk/content-blocks'

// Shallow mock CopyButton — wiring tests, not behavior tests
vi.mock('@/components/chat/CopyButton', () => ({
  CopyButton: ({ text, variant, hidden }: { text: string; variant?: string; hidden?: boolean }) => (
    hidden ? null : <button data-testid="copy-button" data-text={text} data-variant={variant} />
  ),
}))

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

describe('UserMessage Component', () => {
  describe('Layout and Structure', () => {
    it('USERMSG-UNIT-001: should render with right alignment (justify-end)', () => {
      render(<UserMessage content="Test message" />)
      const container = screen.getByTestId('user-message')
      expect(container).toHaveClass('flex', 'justify-end')
    })

    it('USERMSG-UNIT-002: should carry the brand gold-soft tint + hairline + carve-out', () => {
      // S4 (2026-06-03): neutral user bubble — surface fill, NO gold tint, NO
      // border hairline; asymmetric 12/12/2/12 radius (_finalized .msg-user-bubble).
      render(<UserMessage content="Test message" />)
      const bubble = screen.getByTestId('user-message-bubble')
      expect(bubble).toHaveClass('bg-orion-surface')
      expect(bubble).toHaveClass('rounded-userbubble')
      expect(bubble).not.toHaveClass('bg-orion-gold/[0.12]')
      expect(bubble).not.toHaveClass('border-orion-gold/20')
    })

    it('USERMSG-UNIT-003: should have foreground text color', () => {
      render(<UserMessage content="Test message" />)
      const bubble = screen.getByTestId('user-message-bubble')
      expect(bubble).toHaveClass('text-orion-fg')
    })

    it('USERMSG-UNIT-004: should have correct padding (14×18)', () => {
      render(<UserMessage content="Test message" />)
      const bubble = screen.getByTestId('user-message-bubble')
      expect(bubble).toHaveClass('px-[18px]', 'py-[14px]')
    })

    it('USERMSG-UNIT-005: should constrain width to 70%', () => {
      // The width cap lives on the right-aligned column that wraps the bubble
      // and its action row; the bubble fills the column (max-w-full).
      render(<UserMessage content="Test message" />)
      const column = screen.getByTestId('user-message-column')
      expect(column).toHaveClass('max-w-[70%]')
    })
  })

  describe('Content Display', () => {
    it('USERMSG-UNIT-006: should display the provided content', () => {
      render(<UserMessage content="Draft an email to Sarah about the Q4 roadmap" />)
      expect(screen.getByText('Draft an email to Sarah about the Q4 roadmap')).toBeInTheDocument()
    })

    it('USERMSG-UNIT-007: should have 14px font size with relaxed leading', () => {
      render(<UserMessage content="Test message" />)
      const paragraph = screen.getByText('Test message')
      expect(paragraph).toHaveClass('text-orion-md', 'leading-normal')
    })
  })

  describe('Accessibility', () => {
    it('USERMSG-UNIT-008: should have article role for semantic markup', () => {
      render(<UserMessage content="Test message" />)
      const article = screen.getByRole('article')
      expect(article).toBeInTheDocument()
    })
  })

  describe('Copy Button Integration', () => {
    it('USERMSG-UNIT-009: copy sits in an action row below the bubble, not inside it', () => {
      // Copy moved out of the bubble into a row beneath it (inside the column).
      render(<UserMessage content="Test message" />)
      const column = screen.getByTestId('user-message-column')
      const bubble = screen.getByTestId('user-message-bubble')
      const copy = screen.getByTestId('copy-button')
      expect(column.contains(copy)).toBe(true)
      expect(bubble.contains(copy)).toBe(false)
    })

    it('USERMSG-UNIT-010: CopyButton is present inside bubble', () => {
      render(<UserMessage content="Test message" />)
      expect(screen.getByTestId('copy-button')).toBeInTheDocument()
    })

    it('USERMSG-UNIT-011: CopyButton receives content as text prop', () => {
      render(<UserMessage content="My message text" />)
      const copyBtn = screen.getByTestId('copy-button')
      expect(copyBtn).toHaveAttribute('data-text', 'My message text')
    })

    it('USERMSG-UNIT-012: CopyButton has variant="user"', () => {
      render(<UserMessage content="Test message" />)
      const copyBtn = screen.getByTestId('copy-button')
      expect(copyBtn).toHaveAttribute('data-variant', 'user')
    })
  })

  describe('Visual Annotation Display', () => {
    it('USERMSG-UNIT-013: renders visual annotations as an image preview instead of raw JSON', () => {
      render(<UserMessage content={visualAnnotationMessage()} contentBlocks={[IMAGE_BLOCK]} />)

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
      expect(screen.getByTestId('copy-button')).toHaveAttribute(
        'data-text',
        expect.not.stringContaining('<visual_annotation>'),
      )
    })
  })
})
