/**
 * Bot IPC Command Tests
 *
 * Verifies each Tauri invoke wrapper:
 * - botGetStatus calls invoke('bot_get_status')
 * - botConfigurePlatform passes platform, token, enabled
 * - botConfirmPairing passes platform, pairingCode
 * - botRevokePairing passes platform, pairingId
 * - botGetPairings calls invoke('bot_get_pairings')
 * - Each function returns the invoke result
 * - BotPairing interface uses confirmedAt (not pairedAt) (C8)
 * - No type collision with DB schema types (C9)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { BotPairing } from '@/lib/ipc/bot'

// ─── Mock Setup ──────────────────────────────────────────────────

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue({}),
}))

import { invoke } from '@tauri-apps/api/core'
import {
  botGetStatus,
  botConfigurePlatform,
  botConfirmPairing,
  botRevokePairing,
  botGetPairings,
} from '@/lib/ipc/bot'

// ─── Tests ───────────────────────────────────────────────────────

describe('Bot IPC commands', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  // ═══════════════════════════════════════════════════════════════
  // botGetStatus
  // ═══════════════════════════════════════════════════════════════

  describe('botGetStatus', () => {
    it('calls invoke with bot_get_status', async () => {
      await botGetStatus()
      expect(invoke).toHaveBeenCalledWith('bot_get_status')
    })

    it('returns the invoke result', async () => {
      vi.mocked(invoke).mockResolvedValueOnce({ running: true })
      const result = await botGetStatus()
      expect(result).toEqual({ running: true })
    })

    it('returns running: false when service is stopped', async () => {
      vi.mocked(invoke).mockResolvedValueOnce({ running: false })
      const result = await botGetStatus()
      expect(result.running).toBe(false)
    })

    it('propagates invoke rejection', async () => {
      vi.mocked(invoke).mockRejectedValueOnce(new Error('IPC failure'))
      await expect(botGetStatus()).rejects.toThrow('IPC failure')
    })
  })

  // ═══════════════════════════════════════════════════════════════
  // botConfigurePlatform
  // ═══════════════════════════════════════════════════════════════

  describe('botConfigurePlatform', () => {
    it('calls invoke with bot_configure_platform and correct args', async () => {
      await botConfigurePlatform('telegram', 'tok_123', true)
      expect(invoke).toHaveBeenCalledWith('bot_configure_platform', {
        platform: 'telegram',
        token: 'tok_123',
        enabled: true,
      })
    })

    it('passes null token when disabling', async () => {
      await botConfigurePlatform('discord', null, false)
      expect(invoke).toHaveBeenCalledWith('bot_configure_platform', {
        platform: 'discord',
        token: null,
        enabled: false,
      })
    })

    it('returns the invoke result (void)', async () => {
      vi.mocked(invoke).mockResolvedValueOnce(undefined)
      const result = await botConfigurePlatform('telegram', 'tok', true)
      expect(result).toBeUndefined()
    })

    it('propagates invoke rejection', async () => {
      vi.mocked(invoke).mockRejectedValueOnce(new Error('bad token'))
      await expect(botConfigurePlatform('telegram', 'bad', true)).rejects.toThrow('bad token')
    })
  })

  // ═══════════════════════════════════════════════════════════════
  // botConfirmPairing
  // ═══════════════════════════════════════════════════════════════

  describe('botConfirmPairing', () => {
    it('calls invoke with bot_confirm_pairing and correct args', async () => {
      await botConfirmPairing('telegram', 'ABC123')
      expect(invoke).toHaveBeenCalledWith('bot_confirm_pairing', {
        platform: 'telegram',
        pairingCode: 'ABC123',
      })
    })

    it('passes discord platform correctly', async () => {
      await botConfirmPairing('discord', 'XYZ789')
      expect(invoke).toHaveBeenCalledWith('bot_confirm_pairing', {
        platform: 'discord',
        pairingCode: 'XYZ789',
      })
    })

    it('returns the invoke result (void)', async () => {
      vi.mocked(invoke).mockResolvedValueOnce(undefined)
      const result = await botConfirmPairing('telegram', 'CODE')
      expect(result).toBeUndefined()
    })
  })

  // ═══════════════════════════════════════════════════════════════
  // botRevokePairing
  // ═══════════════════════════════════════════════════════════════

  describe('botRevokePairing', () => {
    it('calls invoke with bot_revoke_pairing and correct args', async () => {
      await botRevokePairing('telegram', 'bpair_001')
      expect(invoke).toHaveBeenCalledWith('bot_revoke_pairing', {
        platform: 'telegram',
        pairingId: 'bpair_001',
      })
    })

    it('passes discord platform correctly', async () => {
      await botRevokePairing('discord', 'bpair_002')
      expect(invoke).toHaveBeenCalledWith('bot_revoke_pairing', {
        platform: 'discord',
        pairingId: 'bpair_002',
      })
    })

    it('returns the invoke result (void)', async () => {
      vi.mocked(invoke).mockResolvedValueOnce(undefined)
      const result = await botRevokePairing('telegram', 'id')
      expect(result).toBeUndefined()
    })
  })

  // ═══════════════════════════════════════════════════════════════
  // botGetPairings
  // ═══════════════════════════════════════════════════════════════

  describe('botGetPairings', () => {
    it('calls invoke with bot_get_pairings', async () => {
      await botGetPairings()
      expect(invoke).toHaveBeenCalledWith('bot_get_pairings')
    })

    it('returns void (fire-and-trigger pattern)', async () => {
      vi.mocked(invoke).mockResolvedValueOnce(undefined)
      const result = await botGetPairings()
      expect(result).toBeUndefined()
    })
  })
})

// ═══════════════════════════════════════════════════════════════════
// BotPairing interface (compile-time + runtime)
// ═══════════════════════════════════════════════════════════════════

describe('BotPairing interface', () => {
  it('has confirmedAt field (not pairedAt)', () => {
    const pairing: BotPairing = {
      id: 'bpair_001',
      platform: 'telegram',
      platformUserId: '123',
      platformUsername: 'user',
      platformChatId: 'chat_1',
      confirmedAt: '2026-01-01T00:00:00Z',
    }

    expect(pairing.confirmedAt).toBe('2026-01-01T00:00:00Z')
    expect('pairedAt' in pairing).toBe(false)
  })

  it('allows null platformUsername', () => {
    const pairing: BotPairing = {
      id: 'bpair_002',
      platform: 'discord',
      platformUserId: '456',
      platformUsername: null,
      platformChatId: 'chat_2',
      confirmedAt: '2026-02-01T00:00:00Z',
    }

    expect(pairing.platformUsername).toBeNull()
  })
})

// C9 (type name collision) is a compile-time concern verified by tsc --noEmit.
// DB schema types are now prefixed with Db (DbBotPairing, DbBotSession)
// while IPC types keep the clean names (BotPairing, BotStatus).
