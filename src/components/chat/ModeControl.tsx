/**
 * ModeControl — composer ctrl-strip permission-mode selector.
 *
 * Exposes exactly the two engine-neutral access profiles. Plan remains an
 * internal workflow behavior and is intentionally absent from this selector.
 *
 * #587 Phase B (D3): switching to Unrestricted goes through a one-time consent
 * dialog whose acknowledgement Rust records as an identity-scoped receipt.
 * The store only holds the REQUESTED profile; the Rust runtime gate reduces
 * it to Sandboxed without a current receipt, and this control mirrors that
 * ("Sandboxed (consent needed)") so the label is never a lie.
 */

'use client'

import { useCallback, useEffect, useState } from 'react'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { cn } from '@/lib/utils'
import { useChatSettingsStore, type AccessMode } from '@/stores/chatSettingsStore'
import { useUnrestrictedConsentStore } from '@/stores/unrestrictedConsentStore'
import { MenuShell, MenuHeader, MenuItem, usePopoverDismiss, useDropDirection } from './ComposerMenu'
import { getAccessPolicyRollout, type AccessPolicyRollout } from '@/lib/ipc/access-policy'
import { UnrestrictedConsentDialog } from './UnrestrictedConsentDialog'

/** Emitted by Rust `send_message` when it reduced a requested Unrestricted. */
export const ACCESS_MODE_REDUCED_EVENT = 'orion://access-mode/reduced'

const MODE_ITEMS: { id: AccessMode; label: string; description: string; num: string }[] = [
  { id: 'sandboxed', label: 'Sandboxed', description: 'Contained to approved workspace paths; asks before risky actions', num: '1' },
  {
    id: 'unrestricted',
    label: 'Unrestricted',
    description: 'Risk: can read, change, and delete files anywhere your account can access; explicit blocks and safety floors still apply',
    num: '2',
  },
]

function triggerLabel(mode: AccessMode): string {
  return mode === 'unrestricted' ? 'Unrestricted' : 'Sandboxed'
}

export function ModeControl({ className, disabled }: { className?: string; disabled?: boolean }) {
  const mode = useChatSettingsStore((s) => s.requestedAccessMode)
  const setMode = useChatSettingsStore((s) => s.setAccessMode)
  const consent = useUnrestrictedConsentStore((s) => s.state)
  const refreshConsent = useUnrestrictedConsentStore((s) => s.refresh)
  const [rollout, setRollout] = useState<AccessPolicyRollout | null>(null)
  const [open, setOpen] = useState(false)
  const [consentOpen, setConsentOpen] = useState(false)
  const ref = usePopoverDismiss(open, () => setOpen(false))
  const { dropUp, measure } = useDropDirection(ref, 170)
  const forcedSandboxed = mode === 'unrestricted' && rollout != null && (
    !rollout.enabled || rollout.forceSandboxed
  )
  // Consent state is only known once Rust has reported it; until then the
  // label shows the request and the runtime gate is the safety net.
  const consentPending = mode === 'unrestricted' && consent != null && !consent.acknowledged
  const effectiveSandboxed = forcedSandboxed || consentPending

  useEffect(() => {
    let active = true
    getAccessPolicyRollout()
      .then((state) => {
        if (active) setRollout(state)
      })
      .catch(() => {
        // The enforcement process remains authoritative; unavailable status
        // must not cause the renderer to invent an effective mode.
      })
    void refreshConsent()
    return () => {
      active = false
    }
  }, [refreshConsent])

  // Rust reduced a query's requested Unrestricted → re-read the receipt so the
  // label reflects what actually ran.
  useEffect(() => {
    let unlisten: UnlistenFn | undefined
    let active = true
    listen(ACCESS_MODE_REDUCED_EVENT, () => {
      if (active) void refreshConsent()
    })
      .then((fn) => {
        if (active) unlisten = fn
        else fn()
      })
      .catch(() => {
        // Outside Tauri (tests, web) there is no event bus; nothing to do.
      })
    return () => {
      active = false
      if (unlisten) unlisten()
    }
  }, [refreshConsent])

  useEffect(() => {
    if (disabled) setOpen(false)
  }, [disabled])

  const selectMode = useCallback(
    (next: AccessMode) => {
      if (disabled) return
      setOpen(false)
      if (next === 'unrestricted' && !consent?.acknowledged) {
        // One-time consent moment; the requested profile changes only after
        // Rust confirms the receipt.
        setConsentOpen(true)
        return
      }
      setMode(next)
    },
    [consent?.acknowledged, disabled, setMode],
  )

  const label = forcedSandboxed
    ? 'Sandboxed (forced)'
    : consentPending
      ? 'Sandboxed (consent needed)'
      : triggerLabel(mode)

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        data-testid="mode-toggle"
        disabled={disabled}
        onClick={() => {
          if (disabled) return
          if (!open) measure()
          setOpen((v) => !v)
        }}
        aria-haspopup="menu"
        aria-expanded={open && !disabled}
        aria-label={`Requested mode: ${mode}.${effectiveSandboxed ? ' Effective mode: sandboxed.' : ''} Click to change.`}
        className={cn(
          className,
          mode === 'unrestricted' && !effectiveSandboxed
            ? 'text-orion-error'
            : 'text-orion-fg-faint hover:text-orion-fg-subtle',
        )}
      >
        {label}
      </button>
      {open && !disabled && (
        <div className={cn('absolute left-0 z-50', dropUp ? 'bottom-[calc(100%_+_8px)]' : 'top-[calc(100%_+_8px)]')}>
          <MenuShell minWidth={260}>
            <MenuHeader label="Mode" />
            {forcedSandboxed && (
              <p className="px-3 pb-2 text-[11px] text-orion-fg-muted" role="status">
                Unrestricted is requested, but the runtime safety switch is enforcing Sandboxed.
              </p>
            )}
            {!forcedSandboxed && consentPending && (
              <p className="px-3 pb-2 text-[11px] text-orion-fg-muted" role="status">
                Unrestricted is requested, but you have not acknowledged what it allows. Sandboxed is enforced until you do. Choose Unrestricted to review.
              </p>
            )}
            {MODE_ITEMS.map((m) => (
              <MenuItem
                key={m.id}
                label={m.label}
                num={m.num}
                description={m.description}
                selected={m.id === mode}
                disabled={disabled}
                onSelect={() => selectMode(m.id)}
              />
            ))}
          </MenuShell>
        </div>
      )}
      <UnrestrictedConsentDialog
        open={consentOpen}
        onOpenChange={setConsentOpen}
        onAcknowledged={() => setMode('unrestricted')}
      />
    </div>
  )
}
