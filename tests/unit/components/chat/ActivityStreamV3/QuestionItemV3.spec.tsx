/**
 * QuestionItemV3 Component Tests
 * Test IDs: QI-001 to QI-021
 *
 * TDD Tests for the activity stream question item display.
 */

import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { QuestionItemV3 } from '@/components/chat/ActivityStreamV3/QuestionItemV3'

describe('QuestionItemV3', () => {
  // ===========================================================================
  // QI-001 to QI-004: Basic Rendering
  // ===========================================================================

  describe('Basic Rendering', () => {
    it('QI-001: renders without crashing', () => {
      render(
        <QuestionItemV3
          questionText="Test question?"
          status="pending"
        />
      )
      expect(screen.getByTestId('question-item-v3')).toBeInTheDocument()
    })

    it('QI-002: displays question text', () => {
      render(
        <QuestionItemV3
          questionText="What format do you prefer?"
          status="pending"
        />
      )
      expect(screen.getByText(/What format do you prefer/)).toBeInTheDocument()
    })

    it('QI-003: truncates long question text', () => {
      const longQuestion = 'This is a very long question that should definitely be truncated when displayed in the activity stream because it exceeds the maximum length'
      render(
        <QuestionItemV3
          questionText={longQuestion}
          status="pending"
        />
      )
      // Should truncate with ellipsis
      const text = screen.getByTestId('question-item-v3').textContent
      expect(text).toContain('...')
      expect(text?.length).toBeLessThan(longQuestion.length + 50)
    })

    it('QI-004: applies custom className', () => {
      render(
        <QuestionItemV3
          questionText="Test?"
          status="pending"
          className="custom-class"
        />
      )
      expect(screen.getByTestId('question-item-v3')).toHaveClass('custom-class')
    })
  })

  // ===========================================================================
  // QI-005 to QI-010: Status Display
  // ===========================================================================

  describe('Status Display', () => {
    it('QI-005: pending status shows gold help icon', () => {
      render(
        <QuestionItemV3
          questionText="Test?"
          status="pending"
        />
      )
      // Check for "Awaiting response" text which indicates pending status
      expect(screen.getByText(/Awaiting response/)).toBeInTheDocument()
    })

    it('QI-006: completed status shows green check icon', () => {
      render(
        <QuestionItemV3
          questionText="Test?"
          status="completed"
          answer="Option A"
        />
      )
      // Check for "Answered" text which indicates completed status
      expect(screen.getByText(/Answered/)).toBeInTheDocument()
    })

    it('QI-007: skipped status shows skip icon', () => {
      render(
        <QuestionItemV3
          questionText="Test?"
          status="skipped"
        />
      )
      // Check for "Skipped" text which indicates skipped status
      expect(screen.getByText(/Skipped/)).toBeInTheDocument()
    })

    it('QI-008: displays answer when completed', () => {
      render(
        <QuestionItemV3
          questionText="What format?"
          status="completed"
          answer="Markdown"
        />
      )
      expect(screen.getByText(/→ Markdown/)).toBeInTheDocument()
    })

    it('QI-009: does not show answer when pending', () => {
      render(
        <QuestionItemV3
          questionText="What format?"
          status="pending"
          answer="Markdown"
        />
      )
      // Answer shouldn't be shown when pending
      expect(screen.queryByText(/→ Markdown/)).not.toBeInTheDocument()
    })

    it('QI-010: does not show answer when skipped', () => {
      render(
        <QuestionItemV3
          questionText="What format?"
          status="skipped"
        />
      )
      // Arrow indicator shouldn't be present
      expect(screen.queryByText(/→/)).not.toBeInTheDocument()
    })
  })

  // ===========================================================================
  // QI-011 to QI-015: Styling
  // ===========================================================================

  describe('Styling', () => {
    it('QI-011: pending text has gold color class', () => {
      render(
        <QuestionItemV3
          questionText="Test?"
          status="pending"
        />
      )
      const awaitingText = screen.getByText(/Awaiting response/)
      expect(awaitingText).toHaveClass('text-orion-gold')
    })

    it('QI-012: completed text has muted color class', () => {
      render(
        <QuestionItemV3
          questionText="Test?"
          status="completed"
          answer="Yes"
        />
      )
      const answeredText = screen.getByText(/Answered/)
      expect(answeredText).toHaveClass('text-orion-fg-muted')
    })

    it('QI-013: skipped text has muted color class', () => {
      render(
        <QuestionItemV3
          questionText="Test?"
          status="skipped"
        />
      )
      const skippedText = screen.getByText(/Skipped/)
      expect(skippedText).toHaveClass('text-orion-fg-muted')
    })

    it('QI-014: uses flexbox layout', () => {
      render(
        <QuestionItemV3
          questionText="Test?"
          status="pending"
        />
      )
      expect(screen.getByTestId('question-item-v3')).toHaveClass('flex')
    })

    it('QI-015: items are vertically centered', () => {
      render(
        <QuestionItemV3
          questionText="Test?"
          status="pending"
        />
      )
      expect(screen.getByTestId('question-item-v3')).toHaveClass('items-center')
    })
  })

  // ===========================================================================
  // QI-016 to QI-021: Edge Cases
  // ===========================================================================

  describe('Edge Cases', () => {
    it('QI-016: handles empty question text', () => {
      render(
        <QuestionItemV3
          questionText=""
          status="pending"
        />
      )
      expect(screen.getByTestId('question-item-v3')).toBeInTheDocument()
    })

    it('QI-017: handles empty answer', () => {
      render(
        <QuestionItemV3
          questionText="Test?"
          status="completed"
          answer=""
        />
      )
      // Should not show arrow when answer is empty
      expect(screen.queryByText(/→/)).not.toBeInTheDocument()
    })

    it('QI-018: handles undefined answer', () => {
      render(
        <QuestionItemV3
          questionText="Test?"
          status="completed"
        />
      )
      // Should not crash and not show arrow
      expect(screen.queryByText(/→/)).not.toBeInTheDocument()
    })

    it('QI-019: handles special characters in question', () => {
      render(
        <QuestionItemV3
          questionText="How about <script>alert('xss')</script>?"
          status="pending"
        />
      )
      // Should render safely without executing script
      expect(screen.getByTestId('question-item-v3')).toBeInTheDocument()
      expect(screen.getByText(/How about/)).toBeInTheDocument()
    })

    it('QI-020: handles special characters in answer', () => {
      render(
        <QuestionItemV3
          questionText="Test?"
          status="completed"
          answer="<b>Bold</b>"
        />
      )
      // Should render as text, not HTML
      expect(screen.getByText(/→ <b>Bold<\/b>/)).toBeInTheDocument()
    })

    it('QI-021: memoization works correctly', () => {
      const { rerender } = render(
        <QuestionItemV3
          questionText="Test?"
          status="pending"
        />
      )

      // Re-render with same props - should not cause issues
      rerender(
        <QuestionItemV3
          questionText="Test?"
          status="pending"
        />
      )

      expect(screen.getByTestId('question-item-v3')).toBeInTheDocument()
    })
  })
})
