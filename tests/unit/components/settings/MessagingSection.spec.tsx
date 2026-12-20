/**
 * MessagingSection Tests
 *
 * Verifies:
 * - Renders without crashing
 * - Shows loading state when not initialized
 * - Shows platform cards for Telegram and Discord
 * - Section headers use correct design tokens
 * - Has data-testid="messaging-section"
 * - Renders PairingManager section
 * - Renders PairingCodeEntry section
 * - Calls init() on mount
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'

// ─── Mock Setup ──────────────────────────────────────────────────

const mockInit = vi.fn()
const mockSetToken = vi.fn()
const mockSetEnabled = vi.fn()
const mockConfirmPairing = vi.fn()
const mockRevokePairing = vi.fn()
const mockDestroy = vi.fn()

type PlatformState = { status: 'disconnected' | 'connecting' | 'connected' | 'error'; error: string | null; hasToken: boolean }

const DEFAULT_STORE: {
  initialized: boolean
  telegram: PlatformState
  discord: PlatformState
  pairings: Array<{ id: string; platform: string; platformUserId: string; platformUsername: string; platformChatId: string; confirmedAt: string }>
  serviceRunning: boolean
  init: ReturnType<typeof vi.fn>
  setToken: ReturnType<typeof vi.fn>
  setEnabled: ReturnType<typeof vi.fn>
  confirmPairing: ReturnType<typeof vi.fn>
  revokePairing: ReturnType<typeof vi.fn>
  destroy: ReturnType<typeof vi.fn>
  refreshPairings: ReturnType<typeof vi.fn>
} = {
  initialized: true,
  telegram: { status: 'disconnected', error: null, hasToken: false },
  discord: { status: 'disconnected', error: null, hasToken: false },
  pairings: [],
  serviceRunning: true,
  init: mockInit,
  setToken: mockSetToken,
  setEnabled: mockSetEnabled,
  confirmPairing: mockConfirmPairing,
  revokePairing: mockRevokePairing,
  destroy: mockDestroy,
  refreshPairings: vi.fn(),
}

let storeOverrides: Partial<typeof DEFAULT_STORE> = {}

vi.mock('@/stores/botStore', () => ({
  useBotStore: vi.fn((selector: (s: typeof DEFAULT_STORE) => unknown) => {
    const state = { ...DEFAULT_STORE, ...storeOverrides }
    return selector(state)
  }),
}))

// Mock the messaging sub-components to isolate MessagingSection logic
vi.mock('@/components/settings/messaging', () => ({
  PlatformCard: vi.fn(({ platform, status }: { platform: string; status: string }) => (
    <div data-testid={`platform-card-${platform}`}>
      {platform}: {status}
    </div>
  )),
  PairingManager: vi.fn(({ pairings }: { pairings: unknown[] }) => (
    <div data-testid="pairing-manager">
      {pairings.length} pairings
    </div>
  )),
  PairingCodeEntry: vi.fn(() => (
    <div data-testid="pairing-code-entry">code entry</div>
  )),
}))

import { MessagingSection } from '@/components/settings/MessagingSection'
import { PlatformCard, PairingManager, PairingCodeEntry } from '@/components/settings/messaging'

// ─── Tests ───────────────────────────────────────────────────────

describe('MessagingSection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    storeOverrides = {}
  })

  // ═══════════════════════════════════════════════════════════════
  // Basic rendering
  // ═══════════════════════════════════════════════════════════════

  describe('rendering', () => {
    it('renders without crashing', () => {
      render(<MessagingSection />)
      expect(screen.getByTestId('messaging-section')).toBeInTheDocument()
    })

    it('has data-testid="messaging-section"', () => {
      render(<MessagingSection />)
      expect(screen.getByTestId('messaging-section')).toBeInTheDocument()
    })
  })

  // ═══════════════════════════════════════════════════════════════
  // Loading state
  // ═══════════════════════════════════════════════════════════════

  describe('loading state', () => {
    it('shows loading message when not initialized', () => {
      storeOverrides = { initialized: false }
      render(<MessagingSection />)

      expect(screen.getByText(/loading messaging status/i)).toBeInTheDocument()
      expect(screen.queryByTestId('messaging-section')).not.toBeInTheDocument()
    })

    it('does not show loading message when initialized', () => {
      render(<MessagingSection />)
      expect(screen.queryByText(/loading messaging status/i)).not.toBeInTheDocument()
    })
  })

  // ═══════════════════════════════════════════════════════════════
  // init() on mount
  // ═══════════════════════════════════════════════════════════════

  describe('initialization', () => {
    it('calls init() on mount', () => {
      render(<MessagingSection />)
      expect(mockInit).toHaveBeenCalledTimes(1)
    })
  })

  // ═══════════════════════════════════════════════════════════════
  // Platform cards
  // ═══════════════════════════════════════════════════════════════

  describe('platform cards', () => {
    it('renders a Telegram platform card', () => {
      render(<MessagingSection />)
      expect(screen.getByTestId('platform-card-telegram')).toBeInTheDocument()
    })

    it('renders a Discord platform card', () => {
      render(<MessagingSection />)
      expect(screen.getByTestId('platform-card-discord')).toBeInTheDocument()
    })

    it('passes telegram status to PlatformCard', () => {
      storeOverrides = {
        telegram: { status: 'connected', error: null, hasToken: true },
      }
      render(<MessagingSection />)

      // Find the telegram call among PlatformCard invocations
      const calls = vi.mocked(PlatformCard).mock.calls
      const telegramCall = calls.find((c) => c[0].platform === 'telegram')
      expect(telegramCall).toBeDefined()
      expect(telegramCall![0]).toMatchObject({
        platform: 'telegram',
        status: 'connected',
        error: null,
        hasToken: true,
      })
    })

    it('passes discord status to PlatformCard', () => {
      storeOverrides = {
        discord: { status: 'error', error: 'Bad token', hasToken: true },
      }
      render(<MessagingSection />)

      const calls = vi.mocked(PlatformCard).mock.calls
      const discordCall = calls.find((c) => c[0].platform === 'discord')
      expect(discordCall).toBeDefined()
      expect(discordCall![0]).toMatchObject({
        platform: 'discord',
        status: 'error',
        error: 'Bad token',
        hasToken: true,
      })
    })
  })

  // ═══════════════════════════════════════════════════════════════
  // Section dividers
  // ═══════════════════════════════════════════════════════════════

  describe('section dividers', () => {
    it('renders Paired Users section header', () => {
      render(<MessagingSection />)
      expect(screen.getByText('Paired Users')).toBeInTheDocument()
    })

    it('renders Pair New Device section header', () => {
      render(<MessagingSection />)
      expect(screen.getByText('Pair New Device')).toBeInTheDocument()
    })

    it('section headers use correct design tokens', () => {
      render(<MessagingSection />)
      const header = screen.getByText('Paired Users')
      expect(header).toHaveClass('text-xs')
      expect(header).toHaveClass('uppercase')
      expect(header).toHaveClass('text-orion-fg-faint')
    })
  })

  // ═══════════════════════════════════════════════════════════════
  // PairingManager
  // ═══════════════════════════════════════════════════════════════

  describe('PairingManager', () => {
    it('renders PairingManager component', () => {
      render(<MessagingSection />)
      expect(screen.getByTestId('pairing-manager')).toBeInTheDocument()
    })

    it('passes pairings to PairingManager', () => {
      const mockPairings = [
        {
          id: 'bpair_001',
          platform: 'telegram',
          platformUserId: '123',
          platformUsername: 'alice',
          platformChatId: 'chat_1',
          confirmedAt: '2026-01-01T00:00:00Z',
        },
      ]
      storeOverrides = { pairings: mockPairings }
      render(<MessagingSection />)

      const calls = vi.mocked(PairingManager).mock.calls
      expect(calls.length).toBeGreaterThan(0)
      expect(calls[0][0]).toMatchObject({
        pairings: mockPairings,
      })
      expect(typeof calls[0][0].onRevoke).toBe('function')
    })
  })

  // ═══════════════════════════════════════════════════════════════
  // PairingCodeEntry
  // ═══════════════════════════════════════════════════════════════

  describe('PairingCodeEntry', () => {
    it('renders PairingCodeEntry component', () => {
      render(<MessagingSection />)
      expect(screen.getByTestId('pairing-code-entry')).toBeInTheDocument()
    })

    it('passes onConfirm handler to PairingCodeEntry', () => {
      render(<MessagingSection />)

      const calls = vi.mocked(PairingCodeEntry).mock.calls
      expect(calls.length).toBeGreaterThan(0)
      expect(typeof calls[0][0].onConfirm).toBe('function')
    })
  })
})
