/**
 * BotStore Tests
 *
 * Verifies:
 * - Initial state has correct defaults (disconnected, no pairings, not initialized)
 * - init() only runs once (second call is no-op when initialized)
 * - init() sets initialized: true and serviceRunning from botGetStatus
 * - setToken() sets platform status to 'connecting' optimistically
 * - setToken() calls botConfigurePlatform with correct args
 * - setToken() sets status to 'error' on invoke failure
 * - setEnabled(platform, false) calls invoke with null token
 * - revokePairing() optimistically removes pairing from list
 * - confirmPairing() calls botConfirmPairing with correct args
 * - destroy() resets initialized to false and calls unlisten
 * - Event listener handles botStatus, pairings, and pairingConfirmed events
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { UnlistenFn } from '@tauri-apps/api/event'

// ─── Mock Setup ──────────────────────────────────────────────────

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn().mockResolvedValue((() => {}) as UnlistenFn),
}))

vi.mock('@/lib/ipc/bot', () => ({
  botGetStatus: vi.fn().mockResolvedValue({ running: true }),
  botConfigurePlatform: vi.fn().mockResolvedValue(undefined),
  botConfirmPairing: vi.fn().mockResolvedValue(undefined),
  botRevokePairing: vi.fn().mockResolvedValue(undefined),
  botGetPairings: vi.fn().mockResolvedValue({ requested: true }),
}))

// ─── Tests ───────────────────────────────────────────────────────

describe('botStore', () => {
  let useBotStore: typeof import('@/stores/botStore').useBotStore

  beforeEach(async () => {
    vi.resetModules()
    const mod = await import('@/stores/botStore')
    useBotStore = mod.useBotStore
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  // ═══════════════════════════════════════════════════════════════
  // Initial state
  // ═══════════════════════════════════════════════════════════════

  describe('initial state', () => {
    it('starts with initialized: false', () => {
      expect(useBotStore.getState().initialized).toBe(false)
    })

    it('starts with serviceRunning: false', () => {
      expect(useBotStore.getState().serviceRunning).toBe(false)
    })

    it('starts with empty pairings', () => {
      expect(useBotStore.getState().pairings).toEqual([])
    })

    it('telegram defaults to disconnected with no error', () => {
      const { telegram } = useBotStore.getState()
      expect(telegram.status).toBe('disconnected')
      expect(telegram.error).toBeNull()
      expect(telegram.hasToken).toBe(false)
    })

    it('discord defaults to disconnected with no error', () => {
      const { discord } = useBotStore.getState()
      expect(discord.status).toBe('disconnected')
      expect(discord.error).toBeNull()
      expect(discord.hasToken).toBe(false)
    })
  })

  // ═══════════════════════════════════════════════════════════════
  // init()
  // ═══════════════════════════════════════════════════════════════

  describe('init()', () => {
    it('sets initialized to true after init', async () => {
      await useBotStore.getState().init()
      expect(useBotStore.getState().initialized).toBe(true)
    })

    it('only runs once (second call is no-op)', async () => {
      const { botGetStatus } = await import('@/lib/ipc/bot')
      vi.mocked(botGetStatus).mockClear()

      await useBotStore.getState().init()
      const callsAfterFirst = vi.mocked(botGetStatus).mock.calls.length

      await useBotStore.getState().init()
      // Second call should NOT increase the call count
      expect(vi.mocked(botGetStatus).mock.calls.length).toBe(callsAfterFirst)
    })

    it('sets serviceRunning to true when bot is running', async () => {
      const { botGetStatus } = await import('@/lib/ipc/bot')
      vi.mocked(botGetStatus).mockResolvedValueOnce({ running: true })

      await useBotStore.getState().init()
      expect(useBotStore.getState().serviceRunning).toBe(true)
    })

    it('sets serviceRunning to false when bot is not running', async () => {
      const { botGetStatus } = await import('@/lib/ipc/bot')
      vi.mocked(botGetStatus).mockResolvedValueOnce({ running: false })

      await useBotStore.getState().init()
      expect(useBotStore.getState().serviceRunning).toBe(false)
    })

    it('sets serviceRunning to false when botGetStatus throws', async () => {
      const { botGetStatus } = await import('@/lib/ipc/bot')
      vi.mocked(botGetStatus).mockRejectedValueOnce(new Error('not running'))

      await useBotStore.getState().init()
      expect(useBotStore.getState().serviceRunning).toBe(false)
    })

    it('calls botGetPairings to request initial pairings', async () => {
      const { botGetPairings } = await import('@/lib/ipc/bot')
      vi.mocked(botGetPairings).mockClear()

      await useBotStore.getState().init()
      expect(vi.mocked(botGetPairings)).toHaveBeenCalled()
    })

    it('subscribes to orion://bot/update events', async () => {
      const { listen } = await import('@tauri-apps/api/event')

      await useBotStore.getState().init()
      expect(vi.mocked(listen)).toHaveBeenCalledWith(
        'orion://bot/update',
        expect.any(Function),
      )
    })
  })

  // ═══════════════════════════════════════════════════════════════
  // destroy()
  // ═══════════════════════════════════════════════════════════════

  describe('destroy()', () => {
    it('resets initialized to false', async () => {
      await useBotStore.getState().init()
      expect(useBotStore.getState().initialized).toBe(true)

      useBotStore.getState().destroy()
      expect(useBotStore.getState().initialized).toBe(false)
    })

    it('resets serviceRunning to false', async () => {
      await useBotStore.getState().init()
      expect(useBotStore.getState().serviceRunning).toBe(true)

      useBotStore.getState().destroy()
      expect(useBotStore.getState().serviceRunning).toBe(false)
    })

    it('calls the unlisten function from event subscription', async () => {
      const { listen } = await import('@tauri-apps/api/event')
      const mockUnlisten = vi.fn()
      vi.mocked(listen).mockResolvedValueOnce(mockUnlisten)

      await useBotStore.getState().init()
      useBotStore.getState().destroy()

      expect(mockUnlisten).toHaveBeenCalled()
    })
  })

  // ═══════════════════════════════════════════════════════════════
  // setToken()
  // ═══════════════════════════════════════════════════════════════

  describe('setToken()', () => {
    it('sets platform status to connecting optimistically', async () => {
      const { botConfigurePlatform } = await import('@/lib/ipc/bot')
      // Make the configure call hang so we can observe the intermediate state
      let resolveConfig!: () => void
      vi.mocked(botConfigurePlatform).mockImplementationOnce(
        () => new Promise<void>((r) => { resolveConfig = r }),
      )

      const promise = useBotStore.getState().setToken('telegram', 'tok_123')
      // Intermediate state: connecting
      expect(useBotStore.getState().telegram.status).toBe('connecting')
      expect(useBotStore.getState().telegram.error).toBeNull()

      resolveConfig()
      await promise
    })

    it('calls botConfigurePlatform with platform, token, enabled=true', async () => {
      const { botConfigurePlatform } = await import('@/lib/ipc/bot')

      await useBotStore.getState().setToken('telegram', 'my_token')
      expect(vi.mocked(botConfigurePlatform)).toHaveBeenCalledWith('telegram', 'my_token', true)
    })

    it('sets status to error on invoke failure', async () => {
      const { botConfigurePlatform } = await import('@/lib/ipc/bot')
      vi.mocked(botConfigurePlatform).mockRejectedValueOnce(new Error('Invalid token'))

      await useBotStore.getState().setToken('discord', 'bad_tok')
      expect(useBotStore.getState().discord.status).toBe('error')
      expect(useBotStore.getState().discord.error).toBe('Invalid token')
    })

    it('uses fallback error message for non-Error rejections', async () => {
      const { botConfigurePlatform } = await import('@/lib/ipc/bot')
      vi.mocked(botConfigurePlatform).mockRejectedValueOnce('string error')

      await useBotStore.getState().setToken('telegram', 'bad')
      expect(useBotStore.getState().telegram.error).toBe('Failed to set token')
    })
  })

  // ═══════════════════════════════════════════════════════════════
  // setEnabled()
  // ═══════════════════════════════════════════════════════════════

  describe('setEnabled()', () => {
    it('calls botConfigurePlatform with null token', async () => {
      const { botConfigurePlatform } = await import('@/lib/ipc/bot')

      await useBotStore.getState().setEnabled('telegram', false)
      expect(vi.mocked(botConfigurePlatform)).toHaveBeenCalledWith('telegram', null, false)
    })

    it('sets status to disconnected when disabling succeeds', async () => {
      await useBotStore.getState().setEnabled('discord', false)
      expect(useBotStore.getState().discord.status).toBe('disconnected')
    })

    it('sets status to connecting when enabling', async () => {
      const { botConfigurePlatform } = await import('@/lib/ipc/bot')
      let resolveConfig!: () => void
      vi.mocked(botConfigurePlatform).mockImplementationOnce(
        () => new Promise<void>((r) => { resolveConfig = r }),
      )

      const promise = useBotStore.getState().setEnabled('telegram', true)
      expect(useBotStore.getState().telegram.status).toBe('connecting')

      resolveConfig()
      await promise
    })

    it('sets status to error on invoke failure', async () => {
      const { botConfigurePlatform } = await import('@/lib/ipc/bot')
      vi.mocked(botConfigurePlatform).mockRejectedValueOnce(new Error('Toggle failed'))

      await useBotStore.getState().setEnabled('discord', true)
      expect(useBotStore.getState().discord.status).toBe('error')
      expect(useBotStore.getState().discord.error).toBe('Toggle failed')
    })
  })

  // ═══════════════════════════════════════════════════════════════
  // confirmPairing()
  // ═══════════════════════════════════════════════════════════════

  describe('confirmPairing()', () => {
    it('calls botConfirmPairing with platform and code', async () => {
      const { botConfirmPairing } = await import('@/lib/ipc/bot')

      await useBotStore.getState().confirmPairing('telegram', 'ABC123')
      expect(vi.mocked(botConfirmPairing)).toHaveBeenCalledWith('telegram', 'ABC123')
    })
  })

  // ═══════════════════════════════════════════════════════════════
  // revokePairing()
  // ═══════════════════════════════════════════════════════════════

  describe('revokePairing()', () => {
    it('calls botRevokePairing with platform and pairingId', async () => {
      const { botRevokePairing } = await import('@/lib/ipc/bot')

      await useBotStore.getState().revokePairing('telegram', 'bpair_001')
      expect(vi.mocked(botRevokePairing)).toHaveBeenCalledWith('telegram', 'bpair_001')
    })

    it('optimistically removes pairing from list', async () => {
      // Seed the store with pairings
      useBotStore.setState({
        pairings: [
          {
            id: 'bpair_001',
            platform: 'telegram',
            platformUserId: '123',
            platformUsername: 'alice',
            platformChatId: 'chat_1',
            confirmedAt: '2026-01-01T00:00:00Z',
          },
          {
            id: 'bpair_002',
            platform: 'discord',
            platformUserId: '456',
            platformUsername: 'bob',
            platformChatId: 'chat_2',
            confirmedAt: '2026-01-02T00:00:00Z',
          },
        ],
      })

      await useBotStore.getState().revokePairing('telegram', 'bpair_001')

      const remaining = useBotStore.getState().pairings
      expect(remaining).toHaveLength(1)
      expect(remaining[0].id).toBe('bpair_002')
    })
  })

  // ═══════════════════════════════════════════════════════════════
  // Event listener
  // ═══════════════════════════════════════════════════════════════

  describe('event listener', () => {
    it('updates platform state on botStatus event', async () => {
      const { listen } = await import('@tauri-apps/api/event')
      let eventCallback: (event: { payload: unknown }) => void = () => {}
      vi.mocked(listen).mockImplementationOnce(async (_name, cb) => {
        eventCallback = cb as typeof eventCallback
        return (() => {}) as UnlistenFn
      })

      await useBotStore.getState().init()

      // Simulate a botStatus event
      eventCallback({
        payload: {
          type: 'botStatus',
          platform: 'telegram',
          status: 'connected',
          error: null,
          hasToken: true,
        },
      })

      expect(useBotStore.getState().telegram.status).toBe('connected')
      expect(useBotStore.getState().telegram.hasToken).toBe(true)
    })

    it('updates pairings on pairings event', async () => {
      const { listen } = await import('@tauri-apps/api/event')
      let eventCallback: (event: { payload: unknown }) => void = () => {}
      vi.mocked(listen).mockImplementationOnce(async (_name, cb) => {
        eventCallback = cb as typeof eventCallback
        return (() => {}) as UnlistenFn
      })

      await useBotStore.getState().init()

      const mockPairings = [
        {
          id: 'bpair_100',
          platform: 'discord',
          platformUserId: '999',
          platformUsername: 'user',
          platformChatId: 'chat',
          confirmedAt: '2026-04-01T00:00:00Z',
        },
      ]

      eventCallback({
        payload: { type: 'pairings', pairings: mockPairings },
      })

      expect(useBotStore.getState().pairings).toEqual(mockPairings)
    })

    it('calls refreshPairings on pairingConfirmed event', async () => {
      const { listen } = await import('@tauri-apps/api/event')
      const { botGetPairings } = await import('@/lib/ipc/bot')

      let eventCallback: (event: { payload: unknown }) => void = () => {}
      vi.mocked(listen).mockImplementationOnce(async (_name, cb) => {
        eventCallback = cb as typeof eventCallback
        return (() => {}) as UnlistenFn
      })

      await useBotStore.getState().init()
      vi.mocked(botGetPairings).mockClear()

      eventCallback({ payload: { type: 'pairingConfirmed' } })

      // refreshPairings calls botGetPairings
      expect(vi.mocked(botGetPairings)).toHaveBeenCalled()
    })

    it('ignores botStatus events for unknown platforms', async () => {
      const { listen } = await import('@tauri-apps/api/event')
      let eventCallback: (event: { payload: unknown }) => void = () => {}
      vi.mocked(listen).mockImplementationOnce(async (_name, cb) => {
        eventCallback = cb as typeof eventCallback
        return (() => {}) as UnlistenFn
      })

      await useBotStore.getState().init()

      eventCallback({
        payload: {
          type: 'botStatus',
          platform: 'slack',
          status: 'connected',
          hasToken: true,
        },
      })

      // Neither telegram nor discord should change
      expect(useBotStore.getState().telegram.status).toBe('disconnected')
      expect(useBotStore.getState().discord.status).toBe('disconnected')
    })
  })
})
