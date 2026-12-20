/**
 * MessageFeedback Component Tests
 *
 * Tests for the Langfuse feedback thumbs up/down UI.
 * State machine: idle -> sending -> sent (or idle on error).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MessageFeedback } from '@/components/chat/MessageFeedback'

// Mock the feedback IPC
vi.mock('@/lib/ipc/feedback', () => ({
  sendFeedback: vi.fn(),
}))

import { sendFeedback } from '@/lib/ipc/feedback'

const mockSendFeedback = vi.mocked(sendFeedback)

describe('MessageFeedback', () => {
  const defaultProps = {
    traceId: 'trace_abc123',
    conversationId: 'conv_xyz789',
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mockSendFeedback.mockResolvedValue(undefined)
  })

  it('renders thumbs up and thumbs down buttons', () => {
    render(<MessageFeedback {...defaultProps} />)

    expect(screen.getByLabelText('Thumbs up')).toBeInTheDocument()
    expect(screen.getByLabelText('Thumbs down')).toBeInTheDocument()
  })

  it('sends rating 1 on thumbs up click', async () => {
    render(<MessageFeedback {...defaultProps} />)

    fireEvent.click(screen.getByLabelText('Thumbs up'))

    await waitFor(() => {
      expect(mockSendFeedback).toHaveBeenCalledWith({
        traceId: 'trace_abc123',
        rating: 1,
        conversationId: 'conv_xyz789',
      })
    })
  })

  it('sends rating 0 on thumbs down click', async () => {
    render(<MessageFeedback {...defaultProps} />)

    fireEvent.click(screen.getByLabelText('Thumbs down'))

    await waitFor(() => {
      expect(mockSendFeedback).toHaveBeenCalledWith({
        traceId: 'trace_abc123',
        rating: 0,
        conversationId: 'conv_xyz789',
      })
    })
  })

  it('shows "Thanks" after successful feedback', async () => {
    render(<MessageFeedback {...defaultProps} />)

    fireEvent.click(screen.getByLabelText('Thumbs up'))

    await waitFor(() => {
      expect(screen.getByText('Thanks')).toBeInTheDocument()
    })

    // Buttons should be gone
    expect(screen.queryByLabelText('Thumbs up')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Thumbs down')).not.toBeInTheDocument()
  })

  it('resets to idle on error', async () => {
    mockSendFeedback.mockRejectedValueOnce(new Error('Network error'))

    render(<MessageFeedback {...defaultProps} />)

    fireEvent.click(screen.getByLabelText('Thumbs up'))

    // After error, buttons should be available again
    await waitFor(() => {
      expect(screen.getByLabelText('Thumbs up')).not.toBeDisabled()
      expect(screen.getByLabelText('Thumbs down')).not.toBeDisabled()
    })
  })

  it('disables buttons while sending', async () => {
    // Make sendFeedback hang
    mockSendFeedback.mockImplementation(() => new Promise(() => {}))

    render(<MessageFeedback {...defaultProps} />)

    fireEvent.click(screen.getByLabelText('Thumbs up'))

    await waitFor(() => {
      expect(screen.getByLabelText('Thumbs up')).toBeDisabled()
      expect(screen.getByLabelText('Thumbs down')).toBeDisabled()
    })
  })

  it('prevents double-click during sending', async () => {
    mockSendFeedback.mockImplementation(() => new Promise(() => {}))

    render(<MessageFeedback {...defaultProps} />)

    fireEvent.click(screen.getByLabelText('Thumbs up'))
    fireEvent.click(screen.getByLabelText('Thumbs up'))

    // Should only call once
    expect(mockSendFeedback).toHaveBeenCalledTimes(1)
  })

  it('applies custom className', () => {
    const { container } = render(
      <MessageFeedback {...defaultProps} className="mt-4 custom-class" />
    )

    expect(container.firstChild).toHaveClass('custom-class')
  })
})
