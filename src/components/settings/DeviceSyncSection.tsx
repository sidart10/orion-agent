'use client';

/**
 * DeviceSyncSection — QR Code Pairing UI (P2-06)
 *
 * Settings section for pairing desktop with mobile via QR code.
 * Follows the polling pattern from ConnectionsSection.
 */

import { useState, useEffect, useRef, useCallback } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import {
  syncStartPairing,
  syncConfirmPairing,
  syncGetStatus,
  syncDisconnect,
  type PairingStatus,
  type SyncStatus,
} from '@/lib/ipc/sync';
import { Smartphone, Loader2, Check, X, RefreshCw, Unplug } from 'lucide-react';
import { logger } from '@/lib/logger';
import { Button } from '@/components/ui';
import {
  PairingConfirmDialog,
  type PairingDeviceInfo,
} from '@/components/pairing/PairingConfirmDialog';

/** How often to poll for pairing confirmation (ms). */
const POLL_INTERVAL_MS = 2000;

/** Stop polling after this duration (ms). 5 minutes. */
const POLL_TIMEOUT_MS = 5 * 60 * 1000;

type Phase =
  | 'idle'
  | 'generating'
  | 'scanning' // QR displayed, waiting for mobile
  | 'authorized' // Mobile approved, completing handshake
  | 'connected'
  | 'failed';

export function DeviceSyncSection(): React.JSX.Element {
  const [phase, setPhase] = useState<Phase>('idle');
  const [qrUrl, setQrUrl] = useState<string | null>(null);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [countdown, setCountdown] = useState(300); // 5 min in seconds
  const [showConfirm, setShowConfirm] = useState(false);
  const [deviceInfo, setDeviceInfo] = useState<PairingDeviceInfo>({
    timestamp: Date.now(),
  });

  const pollRef = useRef<NodeJS.Timeout | null>(null);
  const timeoutRef = useRef<NodeJS.Timeout | null>(null);
  const countdownRef = useRef<NodeJS.Timeout | null>(null);

  // ─── Cleanup ────────────────────────────────────────────────────

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
    if (timeoutRef.current) {
      clearTimeout(timeoutRef.current);
      timeoutRef.current = null;
    }
    if (countdownRef.current) {
      clearInterval(countdownRef.current);
      countdownRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => stopPolling();
  }, [stopPolling]);

  // ─── Load initial status ────────────────────────────────────────

  useEffect(() => {
    syncGetStatus()
      .then((status: SyncStatus) => {
        if (status.state === 'Connected' || status.sessionId) {
          setPhase('connected');
          setSessionId(status.sessionId ?? null);
        }
      })
      .catch((e) => logger.error('Failed to get sync status:', e));
  }, []);

  // ─── Polling ────────────────────────────────────────────────────

  const handlePollResult = useCallback(
    (result: PairingStatus) => {
      switch (result.status) {
        case 'pending':
          break; // keep polling
        case 'authorized':
          setPhase('authorized');
          setDeviceInfo({ timestamp: Date.now() });
          setShowConfirm(true);
          break;
        case 'complete':
          stopPolling();
          setPhase('connected');
          setSessionId(result.sessionId);
          setQrUrl(null);
          setShowConfirm(false);
          break;
        case 'failed':
          stopPolling();
          setPhase('failed');
          setError(result.reason);
          setQrUrl(null);
          setShowConfirm(false);
          break;
      }
    },
    [stopPolling],
  );

  const handleConfirmApprove = useCallback(() => {
    setShowConfirm(false);
    // Polling continues — the next poll will pick up 'complete' from the server
  }, []);

  const handleConfirmDeny = useCallback(() => {
    setShowConfirm(false);
    stopPolling();
    setPhase('failed');
    setError('Pairing denied by user.');
    setQrUrl(null);
  }, [stopPolling]);

  const startPolling = useCallback(() => {
    pollRef.current = setInterval(async () => {
      try {
        const result = await syncConfirmPairing();
        handlePollResult(result);
      } catch (e) {
        logger.error('Pairing poll error:', e);
      }
    }, POLL_INTERVAL_MS);

    // Auto-expire after 5 minutes
    timeoutRef.current = setTimeout(() => {
      stopPolling();
      setPhase('failed');
      setError('QR code expired. Please try again.');
      setQrUrl(null);
    }, POLL_TIMEOUT_MS);

    // Countdown timer
    setCountdown(300);
    countdownRef.current = setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) return 0;
        return prev - 1;
      });
    }, 1000);
  }, [handlePollResult, stopPolling]);

  // ─── Actions ────────────────────────────────────────────────────

  const handleStartPairing = async () => {
    setPhase('generating');
    setError(null);
    try {
      const data = await syncStartPairing();
      setQrUrl(data.qrUrl);
      setPhase('scanning');
      startPolling();
    } catch (e) {
      setPhase('failed');
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handleDisconnect = async () => {
    try {
      await syncDisconnect();
      stopPolling();
      setPhase('idle');
      setSessionId(null);
      setQrUrl(null);
      setError(null);
    } catch (e) {
      logger.error('Disconnect failed:', e);
    }
  };

  const handleCancel = () => {
    stopPolling();
    setPhase('idle');
    setQrUrl(null);
    setError(null);
  };

  // ─── Format countdown ──────────────────────────────────────────

  const formatCountdown = (secs: number) => {
    const m = Math.floor(secs / 60);
    const s = secs % 60;
    return `${m}:${s.toString().padStart(2, '0')}`;
  };

  // ─── Render ─────────────────────────────────────────────────────

  return (
    <section aria-labelledby="sync-heading" role="region">
      <div className="flex items-center justify-between mb-4">
        <div className="flex items-center gap-2">
          {/* Visually suppressed: the host card's collapse toggle already
              carries the "Mobile Sync" label (AccountSection Devices card);
              kept in the DOM for aria-labelledby. */}
          <h2 id="sync-heading" className="sr-only">
            Mobile Sync
          </h2>
          {phase === 'connected' && (
            <span className="px-2 py-0.5 text-xs bg-orion-success/10 text-orion-success">
              Connected
            </span>
          )}
        </div>
      </div>

      <p className="text-sm text-orion-fg-muted mb-4">
        <Smartphone className="w-4 h-4 inline mr-1" />
        Pair your mobile device to view Claude sessions, approve permissions, and send messages
        remotely.
      </p>

      {/* ── Idle / Disconnected ── */}
      {phase === 'idle' && (
        <Button
          variant="secondary"
          onClick={handleStartPairing}
          className="flex items-center gap-2 px-4 py-2 text-sm h-auto"
        >
          <Smartphone className="w-4 h-4" />
          Pair Mobile Device
        </Button>
      )}

      {/* ── Generating ── */}
      {phase === 'generating' && (
        <div className="flex items-center gap-2 text-sm text-orion-fg-muted">
          <Loader2 className="w-4 h-4 animate-spin" />
          Generating pairing code...
        </div>
      )}

      {/* ── QR Code Display ── */}
      {(phase === 'scanning' || phase === 'authorized') && qrUrl && (
        <div className="space-y-4">
          <div className="flex flex-col items-center gap-3 p-6 bg-orion-bg-secondary border border-orion-border">
            <div className="bg-white p-3">
              <QRCodeSVG value={qrUrl} size={200} level="M" includeMargin={false} />
            </div>

            {phase === 'scanning' ? (
              <div className="text-center space-y-1">
                <p className="text-sm text-orion-fg">Scan with the Orion mobile app</p>
                <p className="text-xs text-orion-fg-muted">
                  Expires in <span>{formatCountdown(countdown)}</span>
                </p>
                <div className="flex items-center gap-1 text-xs text-orion-fg-muted">
                  <Loader2 className="w-3 h-3 animate-spin" />
                  Waiting for mobile...
                </div>
                <Button
                  variant="tertiary"
                  onClick={() => {
                    navigator.clipboard.writeText(qrUrl);
                    logger.info('Copied pairing URL to clipboard');
                  }}
                  className="mt-2 text-xs text-orion-fg-muted hover:text-orion-fg h-auto p-0"
                >
                  Copy URL (for simulator testing)
                </Button>
              </div>
            ) : (
              <div className="flex items-center gap-2 text-sm text-orion-gold">
                <Loader2 className="w-4 h-4 animate-spin" />
                Mobile approved — completing connection...
              </div>
            )}
          </div>

          <Button
            variant="tertiary"
            onClick={handleCancel}
            className="no-underline flex items-center gap-1 text-xs text-orion-fg-muted hover:text-orion-fg h-auto p-0"
          >
            <X className="w-3 h-3" />
            Cancel
          </Button>
        </div>
      )}

      {/* ── Connected ── */}
      {phase === 'connected' && (
        <div className="space-y-3">
          <div className="flex items-center justify-between p-3 bg-orion-bg-secondary border border-orion-border">
            <div className="flex items-center gap-3">
              <Check className="w-5 h-5 text-orion-success" />
              <div>
                <p className="text-sm font-medium text-orion-fg">Mobile device paired</p>
                {sessionId && (
                  <p className="text-xs text-orion-fg-muted">Session: {sessionId.slice(0, 8)}...</p>
                )}
              </div>
            </div>
            <Button
              variant="destructive"
              onClick={handleDisconnect}
              className="flex items-center gap-1 px-3 py-1 text-sm h-auto"
            >
              <Unplug className="w-3 h-3" />
              Disconnect
            </Button>
          </div>

          <Button
            variant="tertiary"
            onClick={handleStartPairing}
            className="no-underline flex items-center gap-1 text-xs text-orion-fg-muted hover:text-orion-fg h-auto p-0"
          >
            <RefreshCw className="w-3 h-3" />
            Re-pair with new device
          </Button>
        </div>
      )}

      {/* ── Failed ── */}
      {phase === 'failed' && (
        <div className="space-y-3">
          <div className="flex items-center gap-2 p-3 bg-orion-error/10 border border-orion-error/20 text-orion-error text-sm">
            <X className="w-4 h-4 shrink-0" />
            {error || 'Pairing failed. Please try again.'}
          </div>
          <Button
            variant="secondary"
            onClick={handleStartPairing}
            className="flex items-center gap-2 px-4 py-2 text-sm h-auto"
          >
            <RefreshCw className="w-4 h-4" />
            Try Again
          </Button>
        </div>
      )}

      {/* ── Pairing Confirmation Dialog (P2-09) ── */}
      <PairingConfirmDialog
        open={showConfirm}
        deviceInfo={deviceInfo}
        onApprove={handleConfirmApprove}
        onDeny={handleConfirmDeny}
      />
    </section>
  );
}
