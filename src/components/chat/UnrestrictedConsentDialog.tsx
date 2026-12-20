'use client'

/**
 * UnrestrictedConsentDialog (#587 Phase B, D3 / user stories 13–14).
 *
 * The one-time consent moment for the Unrestricted access profile. Names the
 * outward-facing stakes (local file deletion; email, Slack, calendar actions
 * without asking) and what stays protected. Acknowledging writes the
 * authoritative, identity-scoped receipt through Rust; only then does the
 * caller switch the requested profile. No nagging afterwards: a current
 * receipt means the dialog is never shown again for this identity.
 */

import { useState } from 'react'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import {
  UNRESTRICTED_CONSENT_CONSEQUENCES,
  UNRESTRICTED_CONSENT_KEPT,
} from '@/lib/unrestricted-consent'
import { useUnrestrictedConsentStore } from '@/stores/unrestrictedConsentStore'

interface UnrestrictedConsentDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Called only after Rust confirmed the receipt was recorded. */
  onAcknowledged: () => void
}

export function UnrestrictedConsentDialog({
  open,
  onOpenChange,
  onAcknowledged,
}: UnrestrictedConsentDialogProps) {
  const acknowledge = useUnrestrictedConsentStore((s) => s.acknowledge)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleAcknowledge = async () => {
    setBusy(true)
    setError(null)
    try {
      const state = await acknowledge()
      if (!state.acknowledged) {
        setError('Consent could not be recorded. Sandboxed stays in effect.')
        return
      }
      onAcknowledged()
      onOpenChange(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Consent could not be recorded.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => !busy && onOpenChange(v)}>
      <DialogContent className="max-w-md" data-testid="unrestricted-consent-dialog">
        <DialogHeader>
          <DialogTitle>Enable Unrestricted access?</DialogTitle>
          <DialogDescription asChild>
            <div className="space-y-3">
              <p className="text-sm text-orion-fg-muted">
                Unrestricted means full trust. Orion will act on your behalf without asking first.
                It can:
              </p>
              <ul className="space-y-1.5 text-sm text-orion-fg" data-testid="unrestricted-consent-consequences">
                {UNRESTRICTED_CONSENT_CONSEQUENCES.map((line) => (
                  <li key={line} className="flex gap-2">
                    <span aria-hidden="true" className="text-orion-error">•</span>
                    <span>{line}</span>
                  </li>
                ))}
              </ul>
              <p className="text-sm text-orion-fg-muted">What does not change:</p>
              <ul className="space-y-1.5 text-sm text-orion-fg-subtle" data-testid="unrestricted-consent-kept">
                {UNRESTRICTED_CONSENT_KEPT.map((line) => (
                  <li key={line} className="flex gap-2">
                    <span aria-hidden="true">•</span>
                    <span>{line}</span>
                  </li>
                ))}
              </ul>
              <p className="text-xs text-orion-fg-subtle">
                You are asked once per account on this device. You can switch back to Sandboxed at any time.
              </p>
              {error && (
                <p role="alert" className="text-xs text-orion-error" data-testid="unrestricted-consent-error">
                  {error}
                </p>
              )}
            </div>
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2 sm:gap-0">
          <Button
            variant="tertiary"
            size="sm"
            onClick={() => onOpenChange(false)}
            disabled={busy}
            data-testid="unrestricted-consent-cancel"
          >
            Keep Sandboxed
          </Button>
          <Button
            variant="destructive"
            size="sm"
            onClick={handleAcknowledge}
            disabled={busy}
            data-testid="unrestricted-consent-accept"
          >
            {busy ? 'Recording…' : 'I understand, enable Unrestricted'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
