'use client'

/**
 * PairingConfirmDialog — Security confirmation before completing pairing (P2-09)
 *
 * Shows device details and enforces a 5-second delay before the Approve
 * button becomes available. Deny is always immediately available.
 * Auto-cancels after 60 seconds.
 */

import { useState, useEffect, useRef, useCallback } from 'react'
import { Shield, Clock, X, Check, Loader2 } from 'lucide-react'

export interface PairingDeviceInfo {
  deviceName?: string
  city?: string
  timestamp: number // Unix ms
}

interface PairingConfirmDialogProps {
  open: boolean
  deviceInfo: PairingDeviceInfo
  onApprove: () => void
  onDeny: () => void
}

/** Delay (seconds) before Approve button enables. */
const APPROVE_DELAY_SECS = 5

/** Auto-cancel timeout (seconds). */
const AUTO_CANCEL_SECS = 60

export function PairingConfirmDialog({
  open,
  deviceInfo,
  onApprove,
  onDeny,
}: PairingConfirmDialogProps): React.JSX.Element | null {
  const [countdown, setCountdown] = useState(APPROVE_DELAY_SECS)
  const [autoCancel, setAutoCancel] = useState(AUTO_CANCEL_SECS)
  const countdownRef = useRef<NodeJS.Timeout | null>(null)
  const autoCancelRef = useRef<NodeJS.Timeout | null>(null)

  const canApprove = countdown <= 0

  const cleanup = useCallback(() => {
    if (countdownRef.current) {
      clearInterval(countdownRef.current)
      countdownRef.current = null
    }
    if (autoCancelRef.current) {
      clearInterval(autoCancelRef.current)
      autoCancelRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!open) {
      cleanup()
      return
    }

    setCountdown(APPROVE_DELAY_SECS)
    setAutoCancel(AUTO_CANCEL_SECS)

    // Approve delay countdown
    countdownRef.current = setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) return 0
        return prev - 1
      })
    }, 1000)

    // Auto-cancel countdown
    autoCancelRef.current = setInterval(() => {
      setAutoCancel((prev) => {
        if (prev <= 1) {
          onDeny()
          return 0
        }
        return prev - 1
      })
    }, 1000)

    return cleanup
  }, [open, cleanup, onDeny])

  if (!open) return null

  const timestamp = new Date(deviceInfo.timestamp)
  const timeStr = timestamp.toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
  })

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="w-full max-w-sm mx-4 bg-orion-bg border border-orion-border shadow-lg">
        {/* Header */}
        <div className="flex items-center gap-2 px-4 py-3 border-b border-orion-border">
          <Shield className="w-5 h-5 text-orion-gold" />
          <h3 className="text-sm font-medium text-orion-fg">
            Confirm Device Pairing
          </h3>
        </div>

        {/* Device Info */}
        <div className="px-4 py-4 space-y-3">
          <p className="text-sm text-orion-fg-muted">
            A device is requesting to pair with this desktop:
          </p>

          <div className="space-y-2 p-3 bg-orion-bg-secondary border border-orion-border">
            {deviceInfo.deviceName && (
              <div className="flex justify-between text-sm">
                <span className="text-orion-fg-muted">Device</span>
                <span className="text-orion-fg font-medium">
                  {deviceInfo.deviceName}
                </span>
              </div>
            )}
            {deviceInfo.city && (
              <div className="flex justify-between text-sm">
                <span className="text-orion-fg-muted">Location</span>
                <span className="text-orion-fg">{deviceInfo.city}</span>
              </div>
            )}
            <div className="flex justify-between text-sm">
              <span className="text-orion-fg-muted">Time</span>
              <span className="text-orion-fg font-mono">{timeStr}</span>
            </div>
          </div>

          {/* Auto-cancel notice */}
          <div className="flex items-center gap-1 text-xs text-orion-fg-muted">
            <Clock className="w-3 h-3" />
            Auto-cancels in {autoCancel}s
          </div>
        </div>

        {/* Actions */}
        <div className="flex gap-2 px-4 py-3 border-t border-orion-border">
          <button
            onClick={onDeny}
            className="flex-1 flex items-center justify-center gap-1 px-3 py-2 text-sm border border-orion-error/30 text-orion-error hover:bg-orion-error/10 transition-colors"
          >
            <X className="w-4 h-4" />
            Deny
          </button>

          <button
            onClick={onApprove}
            disabled={!canApprove}
            className="flex-1 flex items-center justify-center gap-1 px-3 py-2 text-sm border border-orion-success/30 text-orion-success hover:bg-orion-success/10 transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
          >
            {canApprove ? (
              <>
                <Check className="w-4 h-4" />
                Approve
              </>
            ) : (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Wait {countdown}s
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  )
}
