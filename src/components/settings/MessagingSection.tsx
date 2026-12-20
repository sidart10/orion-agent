'use client'

/**
 * MessagingSection — Settings section for Telegram / Discord bot management.
 *
 * Renders inside SettingsSectionHeader. Contains:
 * - Platform cards (Telegram, Discord) with status + toggle + token config
 * - Paired users list with revoke
 * - Pairing code entry for new pairings
 */

import { useEffect, useCallback } from 'react'
import { useBotStore } from '@/stores/botStore'
import { PlatformCard, PairingManager, PairingCodeEntry } from './messaging'

// ─── Section Divider ──────────────────────────────────────────────

function SectionDivider({ title }: { title: string }) {
  return (
    <div className="mb-3 mt-8">
      <span className="text-xs uppercase tracking-wider font-semibold text-orion-fg-faint small-caps">
        {title}
      </span>
    </div>
  )
}

// ─── Component ────────────────────────────────────────────────────

export function MessagingSection() {
  const telegram = useBotStore((s) => s.telegram)
  const discord = useBotStore((s) => s.discord)
  const pairings = useBotStore((s) => s.pairings)
  const initialized = useBotStore((s) => s.initialized)
  const init = useBotStore((s) => s.init)
  const setToken = useBotStore((s) => s.setToken)
  const setEnabled = useBotStore((s) => s.setEnabled)
  const confirmPairing = useBotStore((s) => s.confirmPairing)
  const revokePairing = useBotStore((s) => s.revokePairing)

  // Initialize store on mount
  useEffect(() => {
    init()
  }, [init])

  // ─── Handlers ─────────────────────────────────────────────────

  const handleTelegramToken = useCallback((token: string) => {
    setToken('telegram', token)
  }, [setToken])

  const handleDiscordToken = useCallback((token: string) => {
    setToken('discord', token)
  }, [setToken])

  const handleTelegramToggle = useCallback((enabled: boolean) => {
    setEnabled('telegram', enabled)
  }, [setEnabled])

  const handleDiscordToggle = useCallback((enabled: boolean) => {
    setEnabled('discord', enabled)
  }, [setEnabled])

  const handleConfirmPairing = useCallback((platform: string, code: string) => {
    confirmPairing(platform, code)
  }, [confirmPairing])

  const handleRevokePairing = useCallback((platform: string, pairingId: string) => {
    revokePairing(platform, pairingId)
  }, [revokePairing])

  // ─── Render ───────────────────────────────────────────────────

  if (!initialized) {
    return (
      <div className="py-8 text-center">
        <span className="text-sm text-orion-fg-muted">Loading messaging status...</span>
      </div>
    )
  }

  return (
    <div data-testid="messaging-section">
      {/* Platform cards */}
      <div className="space-y-4">
        <PlatformCard
          platform="telegram"
          status={telegram.status}
          error={telegram.error}
          hasToken={telegram.hasToken}
          onSetToken={handleTelegramToken}
          onToggle={handleTelegramToggle}
        />
        <PlatformCard
          platform="discord"
          status={discord.status}
          error={discord.error}
          hasToken={discord.hasToken}
          onSetToken={handleDiscordToken}
          onToggle={handleDiscordToggle}
        />
      </div>

      {/* Paired users */}
      <SectionDivider title="Paired Users" />
      <PairingManager pairings={pairings} onRevoke={handleRevokePairing} />

      {/* Pairing code entry */}
      <SectionDivider title="Pair New Device" />
      <PairingCodeEntry onConfirm={handleConfirmPairing} />
    </div>
  )
}
