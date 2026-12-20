/**
 * ThinkingItemV3 Component Tests — boxless collapsible thinking (S3).
 *
 * Reshaped from Brain-icon/Spinner/shimmer to a boxless block: chevron +
 * "Thinking" label + hint header, expandable body, gold blink beam + gold
 * label while streaming (NO Brain, NO Spinner, NO text-shimmer).
 */

import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { ThinkingItemV3 } from '@/components/chat/ActivityStreamV3/ThinkingItemV3'

describe('ThinkingItemV3', () => {
  const shortContent = 'Analyzing the data'
  const longContent =
    'This is a very long thinking content that exceeds the preview length limit and should be truncated when collapsed to show only a portion of the text'

  describe('rendering', () => {
    it('renders the thinking content as a hint when collapsed (default)', () => {
      render(<ThinkingItemV3 content={shortContent} />)

      expect(screen.getByTestId('thinking-item-v3')).toBeInTheDocument()
      // Collapsed by default — the short content fits in the one-line hint.
      expect(screen.getByText(shortContent)).toBeInTheDocument()
    })

    it('renders a "Thinking" label', () => {
      render(<ThinkingItemV3 content={shortContent} />)

      expect(screen.getByText('Thinking')).toBeInTheDocument()
    })

    it('is boxless — no Brain icon, no spinner (not streaming)', () => {
      render(<ThinkingItemV3 content={shortContent} isStreaming={false} />)

      expect(screen.getByTestId('thinking-item-v3').querySelector('svg')).toBeNull()
      expect(screen.queryByTestId('spinner')).not.toBeInTheDocument()
    })

    it('renders no spinner while streaming', () => {
      render(<ThinkingItemV3 content={shortContent} isStreaming={true} />)

      expect(screen.queryByTestId('spinner')).not.toBeInTheDocument()
    })

    it('collapses by default and reveals the full content on click', () => {
      render(<ThinkingItemV3 content={longContent} isStreaming={false} />)

      // Collapsed: the full body is not shown (hint is a truncated one-liner).
      expect(screen.queryByText(longContent)).not.toBeInTheDocument()
      // Expand via the header toggle → full reasoning is revealed.
      fireEvent.click(screen.getByText('Thinking'))
      expect(screen.getByText(longContent)).toBeInTheDocument()
    })
  })

  describe('streaming treatment', () => {
    it('colors the Thinking label gold while streaming (NO shimmer)', () => {
      render(<ThinkingItemV3 content={shortContent} isStreaming={true} />)

      expect(screen.getByText('Thinking')).toHaveClass('text-orion-gold')
      expect(
        screen.getByTestId('thinking-item-v3').querySelector('.text-shimmer'),
      ).toBeNull()
    })

    it('uses a muted (not gold) label when not streaming — matches the tool-name color', () => {
      render(<ThinkingItemV3 content={shortContent} isStreaming={false} />)

      expect(screen.getByText('Thinking')).toHaveClass('text-orion-fg-muted')
    })
  })

  describe('content body', () => {
    it('renders the body in subtle 13px Inter when expanded', () => {
      render(<ThinkingItemV3 content={shortContent} isStreaming={false} />)
      fireEvent.click(screen.getByText('Thinking'))

      const body = screen.getByTestId('thinking-body')
      expect(body).toHaveClass('text-orion-fg-subtle')
      expect(body.className).toContain('text-[13px]')
      expect(body).toHaveTextContent(shortContent)
    })

    it('renders markdown — **bold** becomes <strong>, not literal asterisks', () => {
      render(
        <ThinkingItemV3
          content="**Assessing the Greeting** then refining"
          isStreaming={false}
        />,
      )
      fireEvent.click(screen.getByText('Thinking'))

      const body = screen.getByTestId('thinking-body')
      // The literal "**" must be gone, replaced by a real <strong>.
      expect(body.textContent).not.toContain('**')
      const strong = body.querySelector('strong')
      expect(strong).not.toBeNull()
      expect(strong?.textContent).toBe('Assessing the Greeting')
    })

    it('strips markdown markers from the collapsed hint', () => {
      render(<ThinkingItemV3 content="**Bold start** of reasoning" isStreaming={false} />)
      // Collapsed hint should read cleanly, no raw asterisks.
      expect(screen.getByText('Bold start of reasoning')).toBeInTheDocument()
    })
  })
})
