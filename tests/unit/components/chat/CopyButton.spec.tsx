/**
 * CopyButton Component Tests
 * TDD: Hover-to-copy button for chat bubbles
 *
 * Test IDs: COPYBTN-UNIT-001 through COPYBTN-UNIT-009
 */

import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, act, fireEvent } from '@testing-library/react'
import { CopyButton } from '@/components/chat/CopyButton'

vi.mock('@/lib/utils/clipboard', () => ({
  copyToClipboard: vi.fn(),
}))

// Mock Radix tooltip — respects `open` prop for conditional rendering
vi.mock('@/components/ui/tooltip', () => ({
  TooltipProvider: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Tooltip: ({ children, open }: { children: React.ReactNode; open?: boolean }) => (
    <div data-tooltip-open={String(!!open)}>{children}</div>
  ),
  TooltipTrigger: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  TooltipContent: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="tooltip-content">{children}</div>
  ),
}))

describe('CopyButton Component', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('COPYBTN-UNIT-001: renders with data-testid="copy-button"', () => {
    render(<CopyButton text="Hello" />)
    expect(screen.getByTestId('copy-button')).toBeInTheDocument()
  })

  it('COPYBTN-UNIT-002: hidden when hidden={true} — returns null', () => {
    render(<CopyButton text="Hello" hidden />)
    expect(screen.queryByTestId('copy-button')).not.toBeInTheDocument()
  })

  it('COPYBTN-UNIT-003: hidden when text is empty or whitespace — returns null', () => {
    const { rerender } = render(<CopyButton text="" />)
    expect(screen.queryByTestId('copy-button')).not.toBeInTheDocument()

    rerender(<CopyButton text="   " />)
    expect(screen.queryByTestId('copy-button')).not.toBeInTheDocument()
  })

  it('COPYBTN-UNIT-004: shows Copy icon by default (aria-label "Copy message")', () => {
    render(<CopyButton text="Hello" />)
    const button = screen.getByTestId('copy-button')
    expect(button).toHaveAttribute('aria-label', 'Copy message')
  })

  it('COPYBTN-UNIT-005: shows Check icon after click (aria-label "Copied")', async () => {
    const { copyToClipboard } = await import('@/lib/utils/clipboard')
    vi.mocked(copyToClipboard).mockResolvedValue(undefined)

    render(<CopyButton text="Hello" />)

    await act(async () => {
      fireEvent.click(screen.getByTestId('copy-button'))
    })

    expect(screen.getByTestId('copy-button')).toHaveAttribute('aria-label', 'Copied')
  })

  it('COPYBTN-UNIT-006: calls copyToClipboard with provided text', async () => {
    const { copyToClipboard } = await import('@/lib/utils/clipboard')
    vi.mocked(copyToClipboard).mockResolvedValue(undefined)

    render(<CopyButton text="Some markdown **content**" />)

    await act(async () => {
      fireEvent.click(screen.getByTestId('copy-button'))
    })

    expect(copyToClipboard).toHaveBeenCalledWith('Some markdown **content**')
  })

  it('COPYBTN-UNIT-007: resets to Copy icon after 2s', async () => {
    vi.useFakeTimers()
    const { copyToClipboard } = await import('@/lib/utils/clipboard')
    vi.mocked(copyToClipboard).mockResolvedValue(undefined)

    render(<CopyButton text="Hello" />)

    await act(async () => {
      fireEvent.click(screen.getByTestId('copy-button'))
    })
    expect(screen.getByTestId('copy-button')).toHaveAttribute('aria-label', 'Copied')

    act(() => {
      vi.advanceTimersByTime(2000)
    })
    expect(screen.getByTestId('copy-button')).toHaveAttribute('aria-label', 'Copy message')
  })

  it('COPYBTN-UNIT-008: variant="user" applies white icon class', () => {
    render(<CopyButton text="Hello" variant="user" />)
    const button = screen.getByTestId('copy-button')
    // The Icon within should have the user variant styling
    const svg = button.querySelector('svg')
    expect(svg).toBeTruthy()
    expect(svg?.className.baseVal || svg?.getAttribute('class') || '').toContain('text-white/60')
  })

  it('COPYBTN-UNIT-009: shows NO "Copied!" tooltip popup — confirmation is the inline check', async () => {
    const { copyToClipboard } = await import('@/lib/utils/clipboard')
    vi.mocked(copyToClipboard).mockResolvedValue(undefined)

    render(<CopyButton text="Hello" />)

    await act(async () => {
      fireEvent.click(screen.getByTestId('copy-button'))
    })

    // The off-brand popup is gone; the Check icon + aria-label flip carry the
    // confirmation instead.
    expect(screen.queryByText('Copied!')).not.toBeInTheDocument()
    expect(screen.getByTestId('copy-button')).toHaveAttribute('aria-label', 'Copied')
  })
})
