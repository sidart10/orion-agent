/**
 * PairingManager Tests
 *
 * Verifies:
 * - C8: Uses confirmedAt (not pairedAt) from DB schema
 * - C8: formatDate guards against undefined/null/invalid dates
 * - Renders pairing rows with correct data
 * - Revoke button interaction
 */
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, it, expect, vi } from 'vitest'
import { PairingManager } from '@/components/settings/messaging/PairingManager'
import type { BotPairing } from '@/lib/ipc/bot'

const makePairing = (overrides: Partial<BotPairing> = {}): BotPairing => ({
  id: 'bpair_001',
  platform: 'telegram',
  platformUserId: '12345',
  platformUsername: 'testuser',
  platformChatId: 'chat_001',
  confirmedAt: '2026-03-15T10:00:00Z',
  ...overrides,
})

describe('PairingManager', () => {
  it('renders empty state when no pairings', () => {
    render(<PairingManager pairings={[]} onRevoke={vi.fn()} />)
    expect(screen.getByText(/no paired users/i)).toBeInTheDocument()
  })

  it('renders pairing row with username and formatted date', () => {
    const pairing = makePairing()
    render(<PairingManager pairings={[pairing]} onRevoke={vi.fn()} />)

    expect(screen.getByText('testuser')).toBeInTheDocument()
    // confirmedAt "2026-03-15T10:00:00Z" should render as "Mar 15, 2026"
    expect(screen.getByText(/Mar.*15.*2026/)).toBeInTheDocument()
  })

  it('falls back to platformUserId when platformUsername is null', () => {
    const pairing = makePairing({ platformUsername: null })
    render(<PairingManager pairings={[pairing]} onRevoke={vi.fn()} />)
    expect(screen.getByText('12345')).toBeInTheDocument()
  })

  it('uses confirmedAt field (not pairedAt) for date display', () => {
    // This test verifies the C8 fix — BotPairing must have confirmedAt
    // Use mid-month noon UTC to avoid timezone boundary issues
    const pairing = makePairing({ confirmedAt: '2026-06-15T12:00:00Z' })
    render(<PairingManager pairings={[pairing]} onRevoke={vi.fn()} />)
    expect(screen.getByText(/Jun.*15.*2026/)).toBeInTheDocument()
  })

  it('displays "Unknown" when confirmedAt is undefined', () => {
    const pairing = makePairing({ confirmedAt: undefined as unknown as string })
    render(<PairingManager pairings={[pairing]} onRevoke={vi.fn()} />)
    expect(screen.getByText('Unknown')).toBeInTheDocument()
  })

  it('displays "Unknown" when confirmedAt is null', () => {
    const pairing = makePairing({ confirmedAt: null as unknown as string })
    render(<PairingManager pairings={[pairing]} onRevoke={vi.fn()} />)
    expect(screen.getByText('Unknown')).toBeInTheDocument()
  })

  it('displays "Unknown" for an invalid date string', () => {
    const pairing = makePairing({ confirmedAt: 'not-a-date' })
    render(<PairingManager pairings={[pairing]} onRevoke={vi.fn()} />)
    expect(screen.getByText('Unknown')).toBeInTheDocument()
  })

  it('calls onRevoke with platform and id when revoke button clicked', async () => {
    const user = userEvent.setup()
    const onRevoke = vi.fn()
    const pairing = makePairing()
    render(<PairingManager pairings={[pairing]} onRevoke={onRevoke} />)

    await user.click(screen.getByTestId('revoke-bpair_001'))
    expect(onRevoke).toHaveBeenCalledWith('telegram', 'bpair_001')
  })
})
