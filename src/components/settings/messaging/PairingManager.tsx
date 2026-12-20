'use client'

/**
 * PairingManager — Lists paired messaging users with revoke controls.
 *
 * Shows platform badge, username, paired date, and a revoke button per user.
 */

import { useState, useCallback } from 'react'
import { UserX } from 'lucide-react'
import { Button } from '@/components/ui'
import type { BotPairing } from '@/lib/ipc/bot'

// ─── Platform Badge Styles ────────────────────────────────────────

const PLATFORM_BADGE = {
  telegram: { bg: 'bg-orion-info/20', text: 'text-orion-info', label: 'Telegram' },
  discord:  { bg: 'bg-orion-gold/20', text: 'text-orion-gold', label: 'Discord' },
} as const

// ─── Props ────────────────────────────────────────────────────────

interface PairingManagerProps {
  pairings: BotPairing[]
  onRevoke: (platform: string, pairingId: string) => void
}

// ─── Component ────────────────────────────────────────────────────

export function PairingManager({ pairings, onRevoke }: PairingManagerProps) {
  const [revoking, setRevoking] = useState<string | null>(null)

  const handleRevoke = useCallback(async (platform: string, id: string) => {
    setRevoking(id)
    try {
      onRevoke(platform, id)
    } finally {
      // Optimistic removal clears the item from the list
      setTimeout(() => setRevoking(null), 500)
    }
  }, [onRevoke])

  const formatDate = (iso: string | null | undefined): string => {
    if (!iso) return 'Unknown'
    const d = new Date(iso)
    if (isNaN(d.getTime())) return 'Unknown'
    return d.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    })
  }

  // ─── Empty State ──────────────────────────────────────────────

  if (pairings.length === 0) {
    return (
      <div className="py-6 text-center">
        <p className="text-sm text-orion-fg-muted">
          No paired users yet. Send <span className="text-orion-fg font-semibold">/start</span> to your bot to begin pairing.
        </p>
      </div>
    )
  }

  // ─── Pairing List ─────────────────────────────────────────────

  return (
    <div className="space-y-1" data-testid="pairing-list">
      {pairings.map((pairing) => {
        const badge = PLATFORM_BADGE[pairing.platform as keyof typeof PLATFORM_BADGE] ?? PLATFORM_BADGE.telegram
        const isRevoking = revoking === pairing.id

        return (
          <div
            key={pairing.id}
            className="flex items-center justify-between py-2.5 px-3 hover:bg-orion-gold/[0.04] transition-colors duration-100"
            data-testid={`pairing-row-${pairing.id}`}
          >
            {/* Left: user info */}
            <div className="flex items-center gap-3 min-w-0">
              <span className={`shrink-0 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider ${badge.bg} ${badge.text}`}>
                {badge.label}
              </span>
              <span className="text-sm text-orion-fg truncate">
                {pairing.platformUsername ?? pairing.platformUserId}
              </span>
              <span className="text-[10px] text-orion-fg-subtle shrink-0">
                {formatDate(pairing.confirmedAt)}
              </span>
            </div>

            {/* Right: revoke */}
            <Button
              variant="destructive"
              size="sm"
              onClick={() => handleRevoke(pairing.platform, pairing.id)}
              disabled={isRevoking}
              loading={isRevoking}
              data-testid={`revoke-${pairing.id}`}
            >
              <UserX className="w-3.5 h-3.5 mr-1" />
              Revoke
            </Button>
          </div>
        )
      })}
    </div>
  )
}
