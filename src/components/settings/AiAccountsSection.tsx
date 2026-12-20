'use client';

/**
 * AiAccountsSection — BYOK "AI Accounts" settings tab (VAL-021 + VAL-022 + VAL-024)
 *
 * Editorial-rows layout (user-approved 2026-05-19): flat full-width provider
 * rows with hairline dividers, a status pill + masked preview right-aligned,
 * and a click-to-expand inline key form.
 *
 * Each row reflects per-provider BYOK status from `credentialsListStatus`:
 *   • configured + byok      → "Your key" + masked preview
 *   • configured + credits   → "Orion Credits"
 *   • not configured         → "Not connected"
 *   • byok-without-key       → "Invalid" (explicit error state, never a silent
 *                              fallback to Orion Credits)
 *
 * Expanding a row reveals an inline key form: a masked input, a Verify button
 * (calls `credentialsVerify`), a Save button (calls `credentialsSet`), an
 * inline get-key-help link, and a remove-key affordance for configured rows.
 *
 * The Anthropic field client-side rejects an `sk-ant-oat01-` prefixed value —
 * OAuth tokens are not supported for BYOK.
 *
 * VAL-024 — credential-source switch confirmation:
 *   Saving a key flips a provider Orion Credits → BYOK; removing a key flips it
 *   back. Because this changes which account bills the user, every such switch
 *   is gated behind a confirm dialog explaining the cost shift. The dialog IS
 *   the user-owned billing decision seam (AI-WITH-YOU): explicit, dismissable,
 *   one gold action. The OpenRouter OAuth sign-in is the same Credits → BYOK
 *   switch, so it gets a pre-flight confirm before the browser flow launches.

 *
 * VAL-032 — credential activity log:
 *   An "Activity" subsection lists recent credential mutations (set / delete /
 *   verify) from `credential_audit_log` via `credentialsGetAuditLog`. The read
 *   path runs a 90-day prune; the subsection notes the retention window.
 *
 * VAL-033 — OpenRouter upstream-provider lock:
 *   The OpenRouter card carries an inline upstream-provider lock field
 *   (`OpenRouterProviderLock`). When OpenRouter is BYOK, the sidecar guard
 *   injects `provider.allow_fallbacks:false` + `provider.only:[<slug>]` into
 *   every request body so OpenRouter cannot silently re-route to a pricier
 *   provider and surprise-bill the user's credits.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Eye, EyeOff, ExternalLink } from 'lucide-react';
import type { UnlistenFn } from '@tauri-apps/api/event';
import { Button } from '@/components/ui';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogFooter,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import {
  credentialsSet,
  credentialsDelete,
  credentialsVerify,
  credentialsOpenrouterOauth,
  credentialsGetAuditLog,
  type ProviderStatusView,
  type CredentialAuditEntry,
} from '@/lib/ipc/credentials';
import {
  codexOAuthLogin,
  codexOAuthCancel,
  codexOAuthDisconnect,
  codexOAuthStatus,
  subscribeCodexOAuthEvents,
} from '@/lib/ipc/codex-oauth';
import {
  anthropicOAuthLogin,
  anthropicOAuthCancel,
  anthropicOAuthDisconnect,
  anthropicOAuthStatus,
  subscribeAnthropicOAuthEvents,
} from '@/lib/ipc/anthropic-oauth';
import { useCredentials } from '@/hooks/useCredentials';
import { logger } from '@/lib/logger';
import { OpenRouterProviderLock } from './OpenRouterProviderLock';

// =============================================================================
// Provider catalog — runtime-capable providers only
//
// The credential system covers the 9 providers in `KNOWN_PROVIDERS` (Rust
// `credentials/mod.rs`). together/fireworks/cohere/perplexity were dropped
// entirely — they have no Pi runtime path, so a stored key would be inert.
//
// Google was removed from the OFFERING (not the backend) 2026-07-06 — the
// Rust verify probe + provider allowlist stay dormant so re-adding the row
// later is trivial. Gemini models still run via Orion Credits.
// =============================================================================

interface ProviderDef {
  /** Provider slug — matches the Rust `credentials` IPC provider key. */
  slug: string;
  /** Human label shown in the row. */
  label: string;
  /** Direct key-issuance page (opened in the external browser). */
  getKeyUrl: string;
  /** Short host label for the "Get a key →" link. */
  getKeyHost: string;
  /** True for local providers (Ollama) — no API key, no key form. */
  local?: boolean;
  /**
   * True when the provider supports a browser OAuth sign-in alongside the
   * paste-a-key path. Currently only OpenRouter (PKCE loopback flow, VAL-023).
   */
  oauthCapable?: boolean;
}

export const MAIN_PROVIDERS: ProviderDef[] = [
  {
    slug: 'anthropic',
    label: 'Anthropic',
    getKeyUrl: 'https://console.anthropic.com/settings/keys',
    getKeyHost: 'console.anthropic.com',
  },
  {
    slug: 'openai',
    label: 'OpenAI',
    getKeyUrl: 'https://platform.openai.com/api-keys',
    getKeyHost: 'platform.openai.com',
  },
  {
    slug: 'xai',
    label: 'xAI / Grok',
    getKeyUrl: 'https://console.x.ai',
    getKeyHost: 'console.x.ai',
  },
];

export const MORE_PROVIDERS: ProviderDef[] = [
  {
    slug: 'mistral',
    label: 'Mistral',
    getKeyUrl: 'https://console.mistral.ai/api-keys',
    getKeyHost: 'console.mistral.ai',
  },
  {
    slug: 'groq',
    label: 'Groq',
    getKeyUrl: 'https://console.groq.com/keys',
    getKeyHost: 'console.groq.com',
  },
  {
    slug: 'deepseek',
    label: 'DeepSeek',
    getKeyUrl: 'https://platform.deepseek.com/api_keys',
    getKeyHost: 'platform.deepseek.com',
  },
  {
    slug: 'cerebras',
    label: 'Cerebras',
    getKeyUrl: 'https://cloud.cerebras.ai',
    getKeyHost: 'cloud.cerebras.ai',
  },
  {
    slug: 'openrouter',
    label: 'OpenRouter',
    getKeyUrl: 'https://openrouter.ai/keys',
    getKeyHost: 'openrouter.ai',
    oauthCapable: true,
  },
  {
    slug: 'ollama',
    label: 'Ollama',
    getKeyUrl: '',
    getKeyHost: '',
    local: true,
  },
];

export const ALL_PROVIDERS: ProviderDef[] = [...MAIN_PROVIDERS, ...MORE_PROVIDERS];

/** Anthropic OAuth-token prefix — these are not API keys and are rejected. */
export const ANTHROPIC_OAUTH_PREFIX = 'sk-ant-oat01-';

/** Client-side reject message for an Anthropic OAuth token paste (VAL-022). */
export const ANTHROPIC_OAUTH_REJECT_MESSAGE =
  'OAuth tokens are not supported — paste an API key from console.anthropic.com';

// =============================================================================
// Status styles (per orion-component-standards.md)
// =============================================================================

const STATUS_STYLES = {
  configured: {
    bg: 'bg-orion-success/20',
    text: 'text-orion-success',
    dot: 'bg-orion-success',
  },
  unconfigured: {
    bg: 'bg-orion-fg-muted/20',
    text: 'text-orion-fg-muted',
    dot: 'bg-orion-fg-muted/50',
  },
  invalid: {
    bg: 'bg-orion-error/20',
    text: 'text-orion-error',
    dot: 'bg-orion-error',
  },
  // Local providers (Ollama) — no key, no cloud billing. Info-blue.
  local: {
    bg: 'bg-orion-info/20',
    text: 'text-orion-info',
    dot: 'bg-orion-info',
  },
} as const;

type StatusKey = keyof typeof STATUS_STYLES;

interface RowStatus {
  key: StatusKey;
  /** Pill label. */
  label: string;
  /** Right-side secondary text (masked preview / hint), or null. */
  detail: string | null;
}

/**
 * Derive the editorial-row status display from a provider's BYOK status.
 *
 * Misconfigured BYOK (`credentialSource === 'byok'` but `configured === false`)
 * is surfaced as an explicit `invalid` state — never a silent fallback.
 *
 * `local` (Ollama) short-circuits to a "Local" pill: a local provider has no
 * keychain entry, so falling through would mislabel it "Not connected".
 */
export function deriveRowStatus(status: ProviderStatusView | undefined, local = false): RowStatus {
  if (local) {
    return { key: 'local', label: 'Local', detail: null };
  }
  if (!status) {
    return { key: 'unconfigured', label: 'Not connected', detail: null };
  }
  if (status.credentialSource === 'byok' && !status.configured) {
    return { key: 'invalid', label: 'Invalid', detail: 'Key missing' };
  }
  if (status.configured && status.credentialSource === 'byok') {
    return {
      key: 'configured',
      label: 'Your key',
      detail: status.maskedPreview,
    };
  }
  if (status.configured && status.credentialSource === 'orionCredits') {
    return { key: 'unconfigured', label: 'Not configured', detail: null };
  }
  return { key: 'unconfigured', label: 'Not connected', detail: null };
}

// =============================================================================
// External link helper
// =============================================================================

async function openExternalLink(url: string): Promise<void> {
  try {
    const { openUrl } = await import('@tauri-apps/plugin-opener');
    await openUrl(url);
  } catch (err) {
    logger.warn('[AiAccountsSection] Failed to open external link:', err);
    if (typeof window !== 'undefined') {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }
}

// =============================================================================
// Section divider (matches ModelProviderSettings)
// =============================================================================

function SectionDivider({ title }: { title: string }) {
  return (
    <div className="mb-3">
      <span className="text-xs uppercase tracking-wider font-semibold text-orion-fg-faint small-caps">
        {title}
      </span>
    </div>
  );
}

// =============================================================================
// Source-switch confirm dialog (VAL-024)
//
// The user-owned billing-decision seam. Saving a key switches a provider from
// Orion Credits → BYOK; removing a key switches it back. Each crossing is
// confirmed here, with copy that names the cost shift, before it commits.
// =============================================================================

/**
 * Which credential-source crossing the dialog is confirming.
 *
 * - `toByok` — Orion Credits → the user's own key (Save / OAuth sign-in).
 * - `toCredits` — the user's own key → Orion Credits (Remove key).
 */
type SwitchKind = 'toByok' | 'toCredits';

interface SourceSwitchDialogProps {
  /** The pending crossing, or `null` when no dialog is shown. */
  pending: SwitchKind | null;
  /** Human-readable provider label (e.g. `"Anthropic"`). */
  providerLabel: string;
  /** True while the underlying mutation is in flight. */
  busy: boolean;
  /** User confirmed the switch — commit the mutation. */
  onConfirm: () => void;
  /** User dismissed the dialog — abort, commit nothing. */
  onCancel: () => void;
}

function SourceSwitchDialog({
  pending,
  providerLabel,
  busy,
  onConfirm,
  onCancel,
}: SourceSwitchDialogProps) {
  const open = pending !== null;
  const toByok = pending === 'toByok';

  const title = toByok
    ? `Save your ${providerLabel} API key?`
    : `Remove your ${providerLabel} API key?`;

  const body = toByok
    ? `Requests will be sent directly to ${providerLabel} using the key stored in your OS keychain.`
    : `Your stored ${providerLabel} key will be removed from your OS keychain.`;

  const confirmLabel = toByok ? 'Save key' : 'Remove key';

  return (
    <Dialog open={open} onOpenChange={(v) => !v && !busy && onCancel()}>
      <DialogContent className="max-w-sm" data-testid="source-switch-confirm-dialog">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{body}</DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2 sm:gap-0">
          <Button
            variant="tertiary"
            size="sm"
            onClick={onCancel}
            disabled={busy}
            data-testid="source-switch-cancel"
          >
            Cancel
          </Button>
          <Button
            variant={toByok ? 'default' : 'destructive'}
            size="sm"
            onClick={onConfirm}
            disabled={busy}
            data-testid="source-switch-confirm"
          >
            {busy ? 'Working…' : confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// =============================================================================
// Inline key form
// =============================================================================

interface KeyFormProps {
  provider: ProviderDef;
  status: ProviderStatusView | undefined;
  onSaved: () => void;
  onRemoved: () => void;
}

type VerifyState =
  | { kind: 'idle' }
  | { kind: 'verifying' }
  | { kind: 'verified'; detail: string }
  | { kind: 'rejected'; detail: string };

/**
 * State of the OpenRouter PKCE OAuth sign-in (VAL-023). `pending` covers the
 * full browser round-trip — the user is authorizing in their browser.
 */
type OAuthState = { kind: 'idle' } | { kind: 'pending' } | { kind: 'error'; detail: string };

/**
 * A credential mutation parked behind the source-switch confirm dialog
 * (VAL-024). `kind` selects the dialog copy; `run` is the actual IPC call,
 * deferred until the user confirms.
 */
interface PendingSwitch {
  kind: SwitchKind;
  run: () => Promise<void>;
}

function KeyForm({ provider, status, onSaved, onRemoved }: KeyFormProps) {
  const [secret, setSecret] = useState('');
  const [reveal, setReveal] = useState(false);
  const keyInputRef = useRef<HTMLInputElement | null>(null);
  const [verify, setVerify] = useState<VerifyState>({ kind: 'idle' });
  const [saving, setSaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [oauth, setOauth] = useState<OAuthState>({ kind: 'idle' });
  // VAL-024: the credential-source switch parked behind the confirm dialog.
  const [pendingSwitch, setPendingSwitch] = useState<PendingSwitch | null>(null);

  const isConfigured = status?.configured === true;

  // VAL-022: client-side reject of an Anthropic OAuth token paste.
  const oauthRejected = provider.slug === 'anthropic' && secret.startsWith(ANTHROPIC_OAUTH_PREFIX);

  const canVerify = secret.trim().length > 0 && !oauthRejected && !saving;
  const isVerified = verify.kind === 'verified';

  const handleSecretChange = useCallback((value: string) => {
    setSecret(value);
    setVerify({ kind: 'idle' });
    setFormError(null);
  }, []);

  const handleVerify = useCallback(async () => {
    if (!canVerify) return;
    setVerify({ kind: 'verifying' });
    setFormError(null);
    try {
      const result = await credentialsVerify(provider.slug, secret);
      if (result.valid) {
        setVerify({ kind: 'verified', detail: result.detail });
      } else {
        setVerify({ kind: 'rejected', detail: result.detail });
      }
    } catch (err) {
      logger.warn('[AiAccountsSection] Verify failed:', err);
      setVerify({ kind: 'idle' });
      setFormError("Couldn't verify — check your connection and try again.");
    }
  }, [canVerify, provider.slug, secret]);

  /**
   * Commit a key save (Orion Credits → BYOK). Runs only after the VAL-024
   * confirm dialog is accepted.
   */
  const commitSave = useCallback(async () => {
    setSaving(true);
    setFormError(null);
    try {
      await credentialsSet(provider.slug, secret);
      setSecret('');
      setVerify({ kind: 'idle' });
      onSaved();
    } catch (err) {
      logger.warn('[AiAccountsSection] Save failed:', err);
      setFormError("Couldn't save the key — please try again.");
    } finally {
      setSaving(false);
    }
  }, [provider.slug, secret, onSaved]);

  /**
   * Commit a key removal (BYOK → Orion Credits). Runs only after the VAL-024
   * confirm dialog is accepted.
   */
  const commitRemove = useCallback(async () => {
    setRemoving(true);
    setFormError(null);
    try {
      await credentialsDelete(provider.slug);
      onRemoved();
    } catch (err) {
      logger.warn('[AiAccountsSection] Delete failed:', err);
      setFormError("Couldn't remove the key — please try again.");
    } finally {
      setRemoving(false);
    }
  }, [provider.slug, onRemoved]);

  /**
   * Commit the OpenRouter PKCE OAuth sign-in. This also switches OpenRouter
   * Orion Credits → BYOK, so it runs only after the VAL-024 confirm dialog.
   */
  const commitOauth = useCallback(async () => {
    setOauth({ kind: 'pending' });
    setFormError(null);
    try {
      await credentialsOpenrouterOauth();
      setOauth({ kind: 'idle' });
      onSaved();
    } catch (err) {
      logger.warn('[AiAccountsSection] OpenRouter OAuth failed:', err);
      setOauth({
        kind: 'error',
        detail: "Sign-in didn't complete — try again, or paste a key instead.",
      });
    }
  }, [onSaved]);

  // VAL-024: Save opens the cost-shift confirm dialog; commit waits for accept.
  const handleSave = useCallback(() => {
    if (!isVerified || oauthRejected) return;
    setPendingSwitch({ kind: 'toByok', run: commitSave });
  }, [isVerified, oauthRejected, commitSave]);

  // VAL-024: Remove opens the cost-shift confirm dialog; commit waits for accept.
  const handleRemove = useCallback(() => {
    setPendingSwitch({ kind: 'toCredits', run: commitRemove });
  }, [commitRemove]);

  // VAL-024: OpenRouter OAuth is also a Credits → BYOK switch — pre-flight
  // confirm the cost shift, THEN launch the browser flow.
  const handleOauth = useCallback(() => {
    setPendingSwitch({ kind: 'toByok', run: commitOauth });
  }, [commitOauth]);

  // Run the parked mutation once the user confirms the source switch.
  const handleConfirmSwitch = useCallback(async () => {
    if (!pendingSwitch) return;
    const { run } = pendingSwitch;
    try {
      await run();
    } finally {
      setPendingSwitch(null);
    }
  }, [pendingSwitch]);

  // Dismiss the confirm dialog — abort the switch, commit nothing.
  const handleCancelSwitch = useCallback(() => {
    setPendingSwitch(null);
  }, []);

  // Local providers (Ollama) need no key.
  if (provider.local) {
    return (
      <div className="pb-4 pl-7 pr-1">
        <p className="text-sm text-orion-fg-muted">
          Local — no key needed. Orion talks to Ollama on your machine.
        </p>
      </div>
    );
  }

  const oauthPending = oauth.kind === 'pending';
  const switchBusy = saving || removing || oauthPending;

  // Billing-mode segmented control (settings mockup's central affordance).
  // There is NO source-flip IPC — the source changes only via credentialsSet
  // (→ byok) / credentialsDelete (→ orionCredits), so the segments drive the
  // SAME two mutations the Save / Remove buttons do:
  //  - "Orion credits" while on byok  → the existing Remove-key path (VAL-024
  //    confirm dialog included).
  //  - "Use my own key" while on credits → focuses the key input (a key must
  //    be pasted + verified to switch; we never create the key-less byok
  //    invalid state deliberately).
  const byokActive = status?.credentialSource === 'byok';

  // Plain functions (not useCallback): they sit below the provider.local
  // early return, so hooks are off-limits here per rules-of-hooks.
  const handleSegmentCredits = () => {
    if (!byokActive || switchBusy) return;
    handleRemove();
  };

  const handleSegmentByok = () => {
    if (byokActive || switchBusy) return;
    keyInputRef.current?.focus();
  };

  return (
    <div className="pb-4 pl-7 pr-1 space-y-3">
      {/* VAL-024: credential-source switch confirm dialog */}
      <SourceSwitchDialog
        pending={pendingSwitch?.kind ?? null}
        providerLabel={provider.label}
        busy={switchBusy}
        onConfirm={handleConfirmSwitch}
        onCancel={handleCancelSwitch}
      />

      {/* Billing-mode segmented control */}
      <div className="flex items-center gap-3.5">
        <span className="text-[11px] uppercase tracking-[0.1em] font-semibold text-orion-fg-faint">
          Billing
        </span>
        <div
          role="group"
          aria-label={`${provider.label} billing mode`}
          data-testid={`billing-mode-seg-${provider.slug}`}
          className="inline-flex bg-orion-bg-tertiary border border-orion-border rounded-6 p-0.5"
        >
          <button
            type="button"
            onClick={handleSegmentCredits}
            disabled={switchBusy}
            aria-pressed={!byokActive}
            data-testid={`billing-mode-credits-${provider.slug}`}
            className={`rounded-4 px-3 py-1 text-[11.5px] transition-colors cursor-pointer disabled:opacity-50 ${
              !byokActive
                ? 'bg-orion-surface text-orion-fg font-medium'
                : 'text-orion-fg-subtle hover:text-orion-fg'
            }`}
          >
            Not configured
          </button>
          <button
            type="button"
            onClick={handleSegmentByok}
            disabled={switchBusy}
            aria-pressed={byokActive}
            data-testid={`billing-mode-byok-${provider.slug}`}
            className={`rounded-4 px-3 py-1 text-[11.5px] transition-colors cursor-pointer disabled:opacity-50 ${
              byokActive
                ? 'bg-orion-surface text-orion-fg font-medium'
                : 'text-orion-fg-subtle hover:text-orion-fg'
            }`}
          >
            Use my own key
          </button>
        </div>
      </div>
      <p className="text-xs text-orion-fg-muted leading-relaxed">
        {byokActive
          ? `Requests route directly to ${provider.label} using your saved API key.`
          : `Paste and verify your ${provider.label} API key below (stored locally in your OS keychain).`}
      </p>

      {/* VAL-023: OpenRouter has two entry modes — OAuth sign-in OR paste a key */}
      {provider.oauthCapable && (
        <div className="space-y-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={handleOauth}
            disabled={oauthPending || saving}
          >
            {oauthPending ? 'Waiting for browser authorization…' : `Sign in via ${provider.label}`}
          </Button>
          {oauth.kind === 'error' && (
            <p className="text-xs text-orion-error" role="alert">
              {oauth.detail}
            </p>
          )}
          <div className="flex items-center gap-3">
            <span className="flex-1 h-px bg-orion-border-muted" />
            <span className="text-[10px] uppercase tracking-wider text-orion-fg-faint">
              or paste a key
            </span>
            <span className="flex-1 h-px bg-orion-border-muted" />
          </div>
        </div>
      )}

      {/* Input + Verify + Save row */}
      <div className="flex items-center gap-2">
        <div className="relative flex-1">
          <input
            ref={keyInputRef}
            type={reveal ? 'text' : 'password'}
            value={secret}
            onChange={(e) => handleSecretChange(e.target.value)}
            placeholder={`Paste your ${provider.label} API key`}
            aria-label={`${provider.label} API key`}
            autoComplete="off"
            spellCheck={false}
            className="w-full bg-orion-bg-tertiary border border-orion-border text-sm text-orion-fg placeholder:text-orion-fg-subtle px-3 py-2 pr-10 outline-hidden focus:border-orion-gold transition-colors duration-100"
          />
          <button
            type="button"
            onClick={() => setReveal((r) => !r)}
            aria-label={reveal ? 'Hide key' : 'Show key'}
            className="absolute right-2 top-1/2 -translate-y-1/2 text-orion-fg-muted hover:text-orion-fg transition-colors"
          >
            {reveal ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
          </button>
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={handleVerify}
          disabled={!canVerify || verify.kind === 'verifying'}
        >
          {verify.kind === 'verifying' ? 'Verifying…' : 'Verify'}
        </Button>
        <Button variant="default" size="sm" onClick={handleSave} disabled={!isVerified || saving}>
          {saving ? 'Saving…' : 'Save'}
        </Button>
      </div>

      {/* Anthropic OAuth-token client-side reject (VAL-022) */}
      {oauthRejected && (
        <p className="text-xs text-orion-error" role="alert">
          {ANTHROPIC_OAUTH_REJECT_MESSAGE}
        </p>
      )}

      {/* Verify outcome */}
      {!oauthRejected && verify.kind === 'verified' && (
        <p className="text-xs text-orion-success">Key verified — click Save to use it.</p>
      )}
      {!oauthRejected && verify.kind === 'rejected' && (
        <p className="text-xs text-orion-error" role="alert">
          {verify.detail || 'That key was rejected by the provider.'}
        </p>
      )}
      {formError && (
        <p className="text-xs text-orion-error" role="alert">
          {formError}
        </p>
      )}

      {/* Get-a-key help link + remove affordance */}
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={() => openExternalLink(provider.getKeyUrl)}
          className="inline-flex items-center gap-1.5 text-xs text-orion-gold hover:text-orion-fg transition-colors"
        >
          Get a key
          <ExternalLink className="w-3 h-3" />
          <span className="text-orion-fg-muted">{provider.getKeyHost}</span>
        </button>
        {isConfigured && (
          <Button variant="destructive" size="sm" onClick={handleRemove} disabled={removing}>
            {removing ? 'Removing…' : 'Remove key'}
          </Button>
        )}
      </div>

      {/* VAL-033: OpenRouter upstream-provider lock — the BYOK sharp-edge guard.
          Only OpenRouter routes through a provider-router that can silently
          fall back to a pricier upstream, so only its card carries this. */}
      {provider.slug === 'openrouter' && <OpenRouterProviderLock />}
    </div>
  );
}

// =============================================================================
// Provider row
// =============================================================================

interface ProviderRowProps {
  provider: ProviderDef;
  status: ProviderStatusView | undefined;
  expanded: boolean;
  onToggle: () => void;
  onSaved: () => void;
  onRemoved: () => void;
}

function ProviderRow({
  provider,
  status,
  expanded,
  onToggle,
  onSaved,
  onRemoved,
}: ProviderRowProps) {
  const rowStatus = deriveRowStatus(status, provider.local);
  const style = STATUS_STYLES[rowStatus.key];
  const Chevron = expanded ? ChevronDown : ChevronRight;

  return (
    <div className="border-b border-orion-border-muted last:border-b-0">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        data-testid={`ai-account-row-${provider.slug}`}
        className="w-full flex items-center gap-3 py-4 px-1 text-left hover:bg-orion-gold/[0.04] transition-colors duration-100"
      >
        <span className="text-sm font-medium text-orion-fg">{provider.label}</span>
        <span className="flex items-center gap-2 ml-auto">
          <span className={`w-2 h-2 shrink-0 ${style.dot}`} />
          <span
            className={`px-2 py-0.5 text-[10px] uppercase tracking-wider font-medium ${style.bg} ${style.text}`}
          >
            {rowStatus.label}
          </span>
          {rowStatus.detail && (
            <span className="text-xs text-orion-fg-muted">{rowStatus.detail}</span>
          )}
        </span>
        <Chevron className="w-4 h-4 text-orion-fg-muted shrink-0" />
      </button>

      {expanded && (
        <KeyForm provider={provider} status={status} onSaved={onSaved} onRemoved={onRemoved} />
      )}
    </div>
  );
}

// =============================================================================
// Activity subsection (VAL-032)
//
// A compact list of recent credential mutations (set / delete / verify) from
// the credential_audit_log table. The read path runs a 90-day prune.
// =============================================================================

/** Verb shown for each audit action. */
const AUDIT_ACTION_VERB: Record<CredentialAuditEntry['action'], string> = {
  set: 'Set',
  delete: 'Removed',
  verify: 'Verify',
};

/** Title-case a provider slug for the activity row (e.g. `"anthropic"` → `"Anthropic"`). */
function prettyProvider(slug: string): string {
  return slug.length > 0 ? slug[0].toUpperCase() + slug.slice(1) : slug;
}

/**
 * Render a coarse relative time for an ISO-8601 UTC timestamp.
 *
 * SQLite `datetime('now')` emits `'YYYY-MM-DD HH:MM:SS'` (UTC, no zone). Append
 * a `Z` when the string carries no zone so `Date` parses it as UTC.
 */
export function formatRelativeTime(iso: string, now: number = Date.now()): string {
  const normalized = /[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso.replace(' ', 'T')}Z`;
  const then = new Date(normalized).getTime();
  if (Number.isNaN(then)) return iso;
  const diffMs = Math.max(0, now - then);
  const min = Math.floor(diffMs / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const days = Math.floor(hr / 24);
  return `${days}d ago`;
}

function ActivitySection() {
  const [entries, setEntries] = useState<CredentialAuditEntry[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const rows = await credentialsGetAuditLog(50);
        if (!cancelled) setEntries(rows ?? []);
      } catch (err) {
        logger.warn('[AiAccountsSection] Failed to load credential activity:', err);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div data-testid="credential-activity-section">
      <SectionDivider title="Activity" />

      {loading ? (
        <p className="text-sm text-orion-fg-muted">Loading…</p>
      ) : entries.length === 0 ? (
        <p className="text-sm text-orion-fg-muted" data-testid="credential-activity-empty">
          No credential changes yet.
        </p>
      ) : (
        <div className="border-t border-orion-border-muted">
          {entries.map((entry, i) => (
            <div
              key={`${entry.timestamp}-${entry.provider}-${entry.action}-${i}`}
              data-testid="credential-activity-row"
              className="flex items-center gap-3 py-2.5 px-1 border-b border-orion-border-muted last:border-b-0"
            >
              <span className="text-sm text-orion-fg">
                {AUDIT_ACTION_VERB[entry.action]} {prettyProvider(entry.provider)} key
              </span>
              <span
                className={`text-xs ${entry.success ? 'text-orion-success' : 'text-orion-error'}`}
                aria-label={entry.success ? 'succeeded' : 'failed'}
              >
                {entry.success ? '✓' : '✗'}
              </span>
              <span className="text-xs text-orion-fg-muted ml-auto">
                {formatRelativeTime(entry.timestamp)}
              </span>
            </div>
          ))}
        </div>
      )}

      <p className="text-[10px] text-orion-fg-faint mt-2">
        Credential activity is kept for 90 days.
      </p>
    </div>
  );
}

// =============================================================================
// Codex "Sign in with ChatGPT" card (VAL-006)
//
// Codex is an OAuth-ONLY provider — it reuses your ChatGPT subscription via the
// Codex auth flow (no API key to paste, no Credits → BYOK toggle). It is a
// self-contained card, separate from the BYOK key-paste provider list above.
//
// State is driven entirely by the sidecar's `orion://codexOAuth/*` lifecycle
// events — `codexOAuthLogin()` is fire-and-forget (resolves on command
// delivery, NOT flow completion). The browser is opened in Rust; the auth URL
// never crosses the window IPC boundary.
//
// AI-WITH-YOU: exactly one gold action ("Sign in with ChatGPT") and it is the
// user's explicit move — Orion never signs in on the user's behalf.
// =============================================================================

/** Codex connection state machine, driven by the OAuth lifecycle events. */
type CodexState =
  | { kind: 'loading' }
  | { kind: 'disconnected' }
  | { kind: 'pending'; message: string }
  | {
      kind: 'connected';
      expires?: number;
      planType?: string;
      source?: 'codex-cli' | 'in-app';
    }
  | { kind: 'error'; detail: string };

/** Humanize an epoch-ms expiry timestamp (e.g. "Expires Jun 16, 2026, 8:40 PM"). */
function formatOAuthExpiry(expires: number | undefined): string | null {
  if (typeof expires !== 'number' || !Number.isFinite(expires)) return null;
  const when = new Date(expires);
  if (Number.isNaN(when.getTime())) return null;
  return when.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatCodexExpiry(expires: number | undefined): string | null {
  return formatOAuthExpiry(expires);
}

/** Capitalize a plan slug for display ("plus" → "Plus", "prolite" → "Prolite"). */
function formatCodexPlan(plan: string | undefined): string | null {
  if (!plan) return null;
  return plan.charAt(0).toUpperCase() + plan.slice(1);
}

const FULL_CODEX_PLAN_TYPES = new Set(['plus', 'pro']);
const LIMITED_CODEX_PLAN_TYPES = new Set(['free', 'go', 'prolite']);

function isFullCodexPlan(plan: string | undefined): boolean {
  return !!plan && FULL_CODEX_PLAN_TYPES.has(plan.toLowerCase());
}

function isLimitedCodexPlan(plan: string | undefined): boolean {
  return !!plan && LIMITED_CODEX_PLAN_TYPES.has(plan.toLowerCase());
}

/** Map the wallet source to a human label ("codex-cli" → "Codex CLI"). */
function formatCodexSource(source: 'codex-cli' | 'in-app' | undefined): string | null {
  if (source === 'codex-cli') return 'Codex CLI';
  if (source === 'in-app') return 'in-app login';
  return null;
}

type AnthropicOAuthState =
  | { kind: 'loading' }
  | { kind: 'disconnected' }
  | { kind: 'pending'; message: string }
  | { kind: 'connected'; expires?: number }
  | { kind: 'error'; detail: string };

function AnthropicOAuthCard() {
  const [state, setState] = useState<AnthropicOAuthState>({ kind: 'loading' });
  const expiresRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    let unlisten: UnlistenFn | undefined;

    void (async () => {
      try {
        unlisten = await subscribeAnthropicOAuthEvents({
          onProgress: ({ message }) => {
            setState({
              kind: 'pending',
              message: message || 'Waiting for browser...',
            });
          },
          onComplete: ({ success }) => {
            if (success) {
              setState({
                kind: 'connected',
                expires: expiresRef.current,
              });
              void anthropicOAuthStatus()
                .then((s) => {
                  expiresRef.current = s?.expires;
                  if (s?.connected) {
                    setState({ kind: 'connected', expires: s.expires });
                  }
                })
                .catch(() => {
                  /* keep the optimistic connected state */
                });
            } else {
              setState({
                kind: 'error',
                detail: "Sign-in didn't complete. Please try again.",
              });
            }
          },
          onError: ({ message }) => {
            setState({
              kind: 'error',
              detail: message || "Sign-in didn't complete. Please try again.",
            });
          },
          onDisconnected: () => {
            expiresRef.current = undefined;
            setState({ kind: 'disconnected' });
          },
        });
      } catch (err) {
        logger.warn('[AiAccountsSection] Anthropic event subscribe failed:', err);
      }

      try {
        const status = await anthropicOAuthStatus();
        if (cancelled) return;
        expiresRef.current = status?.expires;
        setState(
          status?.connected
            ? { kind: 'connected', expires: status.expires }
            : { kind: 'disconnected' },
        );
      } catch (err) {
        logger.warn('[AiAccountsSection] Anthropic status read failed:', err);
        if (!cancelled) setState({ kind: 'disconnected' });
      }
    })();

    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, []);

  const handleSignIn = useCallback(() => {
    setState({ kind: 'pending', message: 'Waiting for browser...' });
    void anthropicOAuthLogin().catch((err) => {
      logger.warn('[AiAccountsSection] Anthropic login dispatch failed:', err);
      setState({
        kind: 'error',
        detail: "Couldn't start sign-in. Please try again.",
      });
    });
  }, []);

  const handleCancel = useCallback(() => {
    void anthropicOAuthCancel().catch((err) => {
      logger.warn('[AiAccountsSection] Anthropic cancel failed:', err);
    });
    setState({ kind: 'disconnected' });
  }, []);

  const handleDisconnect = useCallback(() => {
    void anthropicOAuthDisconnect().catch((err) => {
      logger.warn('[AiAccountsSection] Anthropic disconnect failed:', err);
    });
  }, []);

  const pending = state.kind === 'pending';
  const connected = state.kind === 'connected';
  const expiryLabel = connected ? formatOAuthExpiry(state.expires) : null;

  return (
    <div data-testid="anthropic-oauth-card">
      <SectionDivider title="Claude Pro/Max" />

      <div className="bg-orion-bg-tertiary px-4 py-4 space-y-3">
        <div className="flex items-center gap-3">
          <span className="text-sm font-medium text-orion-fg">Sign in with Anthropic</span>
          {connected && (
            <span className="flex items-center gap-2 ml-auto">
              <span className="w-2 h-2 shrink-0 rounded-dot bg-orion-success" />
              <span className="px-2 py-0.5 text-[10px] uppercase tracking-wider font-medium bg-orion-success/20 text-orion-success">
                Connected
              </span>
            </span>
          )}
        </div>

        <p className="text-xs text-orion-fg-muted leading-relaxed">
          Use your Claude Pro or Max subscription through Anthropic OAuth. Requests route directly
          through your own Claude account.
        </p>

        {state.kind === 'disconnected' && (
          <Button variant="default" size="sm" onClick={handleSignIn} data-testid="anthropic-signin">
            Sign in with Anthropic
          </Button>
        )}

        {state.kind === 'loading' && <p className="text-xs text-orion-fg-muted">Loading...</p>}

        {pending && (
          <div className="flex items-center gap-3">
            <span className="text-sm text-orion-fg-muted">{state.message}</span>
            <Button
              variant="tertiary"
              size="sm"
              onClick={handleCancel}
              data-testid="anthropic-cancel"
            >
              Cancel
            </Button>
          </div>
        )}

        {connected && (
          <div className="flex items-center gap-3">
            <span
              className="px-2 py-0.5 text-[11px] font-medium rounded-pill bg-orion-success/20 text-orion-success"
              data-testid="anthropic-wallet"
            >
              Claude Pro/Max
            </span>
            {expiryLabel && <span className="text-xs text-orion-fg-muted">{expiryLabel}</span>}
            <Button
              variant="destructive"
              size="sm"
              onClick={handleDisconnect}
              data-testid="anthropic-disconnect"
              className="ml-auto"
            >
              Disconnect
            </Button>
          </div>
        )}

        {state.kind === 'error' && (
          <div className="space-y-2">
            <p className="text-xs text-orion-error" role="alert">
              {state.detail}
            </p>
            <Button
              variant="default"
              size="sm"
              onClick={handleSignIn}
              data-testid="anthropic-signin"
            >
              Sign in with Anthropic
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

function CodexCard() {
  const [state, setState] = useState<CodexState>({ kind: 'loading' });
  // Latest connected status fields, preserved across event transitions where
  // the event payload doesn't re-carry them (status is the only source of
  // expiry / plan / wallet source).
  const expiresRef = useRef<number | undefined>(undefined);
  const planTypeRef = useRef<string | undefined>(undefined);
  const sourceRef = useRef<'codex-cli' | 'in-app' | undefined>(undefined);

  // Seed initial state from the on-disk status + subscribe to lifecycle events.
  useEffect(() => {
    let cancelled = false;
    let unlisten: UnlistenFn | undefined;

    void (async () => {
      try {
        unlisten = await subscribeCodexOAuthEvents({
          onProgress: ({ message }) => {
            setState({
              kind: 'pending',
              message: message || 'Waiting for browser…',
            });
          },
          onComplete: ({ success }) => {
            if (success) {
              setState({
                kind: 'connected',
                expires: expiresRef.current,
                planType: planTypeRef.current,
                source: sourceRef.current,
              });
              // Re-read status to capture the freshly-persisted expiry + wallet.
              void codexOAuthStatus()
                .then((s) => {
                  expiresRef.current = s?.expires;
                  planTypeRef.current = s?.planType;
                  sourceRef.current = s?.source;
                  if (s?.connected) {
                    setState({
                      kind: 'connected',
                      expires: s.expires,
                      planType: s.planType,
                      source: s.source,
                    });
                  }
                })
                .catch(() => {
                  /* keep the optimistic connected state */
                });
            } else {
              setState({
                kind: 'error',
                detail: "Sign-in didn't complete — please try again.",
              });
            }
          },
          onError: ({ message }) => {
            setState({
              kind: 'error',
              detail: message || "Sign-in didn't complete — please try again.",
            });
          },
          onDisconnected: () => {
            expiresRef.current = undefined;
            planTypeRef.current = undefined;
            sourceRef.current = undefined;
            setState({ kind: 'disconnected' });
          },
        });
      } catch (err) {
        logger.warn('[AiAccountsSection] Codex event subscribe failed:', err);
      }

      try {
        const status = await codexOAuthStatus();
        if (cancelled) return;
        expiresRef.current = status?.expires;
        planTypeRef.current = status?.planType;
        sourceRef.current = status?.source;
        setState(
          status?.connected
            ? {
                kind: 'connected',
                expires: status.expires,
                planType: status.planType,
                source: status.source,
              }
            : { kind: 'disconnected' },
        );
      } catch (err) {
        logger.warn('[AiAccountsSection] Codex status read failed:', err);
        if (!cancelled) setState({ kind: 'disconnected' });
      }
    })();

    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, []);

  // Fire-and-forget — the events drive the UI from here.
  const handleSignIn = useCallback(() => {
    setState({ kind: 'pending', message: 'Waiting for browser…' });
    void codexOAuthLogin().catch((err) => {
      logger.warn('[AiAccountsSection] Codex login dispatch failed:', err);
      setState({
        kind: 'error',
        detail: "Couldn't start sign-in — please try again.",
      });
    });
  }, []);

  const handleCancel = useCallback(() => {
    void codexOAuthCancel().catch((err) => {
      logger.warn('[AiAccountsSection] Codex cancel failed:', err);
    });
    setState({ kind: 'disconnected' });
  }, []);

  const handleDisconnect = useCallback(() => {
    // The sidecar broadcasts `disconnected` — react to that for the final state.
    void codexOAuthDisconnect().catch((err) => {
      logger.warn('[AiAccountsSection] Codex disconnect failed:', err);
    });
  }, []);

  const pending = state.kind === 'pending';
  const connected = state.kind === 'connected';
  const expiryLabel = connected ? formatCodexExpiry(state.expires) : null;

  // Wallet visibility (IMP-004): the active plan + token source. Paid ChatGPT
  // wallets (`plus`, `pro`) are good states; known lower tiers are limited.
  const planLabel = connected ? formatCodexPlan(state.planType) : null;
  const sourceLabel = connected ? formatCodexSource(state.source) : null;
  const isFullPlan = connected && isFullCodexPlan(state.planType);
  const isLimitedPlan = connected && isLimitedCodexPlan(state.planType);
  // "Plus · via Codex CLI"-style line. Plan present → tone by plus/limited;
  // plan unknown → just the source, no plan badge, neutral tone.
  const walletLabel = planLabel
    ? sourceLabel
      ? `${planLabel} · via ${sourceLabel}`
      : planLabel
    : sourceLabel
      ? `via ${sourceLabel}`
      : null;
  const walletToneClass = isFullPlan
    ? 'bg-orion-success/20 text-orion-success'
    : isLimitedPlan
      ? 'bg-orion-warning/20 text-orion-warning'
      : 'bg-orion-bg-secondary text-orion-fg-muted';

  return (
    <div data-testid="codex-oauth-card">
      <SectionDivider title="Codex" />

      <div className="bg-orion-bg-tertiary px-4 py-4 space-y-3">
        <div className="flex items-center gap-3">
          <span className="text-sm font-medium text-orion-fg">Sign in with ChatGPT</span>
          {connected && (
            <span className="flex items-center gap-2 ml-auto">
              <span className="w-2 h-2 shrink-0 rounded-dot bg-orion-success" />
              <span className="px-2 py-0.5 text-[10px] uppercase tracking-wider font-medium bg-orion-success/20 text-orion-success">
                Connected
              </span>
            </span>
          )}
        </div>

        <p className="text-xs text-orion-fg-muted leading-relaxed">
          Use your ChatGPT subscription to run Codex models. Orion connects through Codex auth
          rather than OpenAI&rsquo;s first-party Codex apps — a gray area in OpenAI&rsquo;s terms.
          No spend is billed to your Orion account.
        </p>

        {/* Disconnected / idle → the one gold sign-in action. */}
        {state.kind === 'disconnected' && (
          <Button variant="default" size="sm" onClick={handleSignIn} data-testid="codex-signin">
            Sign in with ChatGPT
          </Button>
        )}

        {/* Loading the initial status. */}
        {state.kind === 'loading' && <p className="text-xs text-orion-fg-muted">Loading…</p>}

        {/* Pending → progress message + a cancel affordance. */}
        {pending && (
          <div className="flex items-center gap-3">
            <span className="text-sm text-orion-fg-muted">{state.message}</span>
            <Button variant="tertiary" size="sm" onClick={handleCancel} data-testid="codex-cancel">
              Cancel
            </Button>
          </div>
        )}

        {/* Connected → wallet (plan · source), expiry, disconnect. */}
        {connected && (
          <div className="space-y-2">
            <div className="flex items-center gap-3">
              {walletLabel && (
                <span
                  className={`px-2 py-0.5 text-[11px] font-medium rounded-pill ${walletToneClass}`}
                  data-testid="codex-wallet"
                >
                  {walletLabel}
                </span>
              )}
              {expiryLabel && <span className="text-xs text-orion-fg-muted">{expiryLabel}</span>}
              <Button
                variant="destructive"
                size="sm"
                onClick={handleDisconnect}
                data-testid="codex-disconnect"
                className="ml-auto"
              >
                Disconnect
              </Button>
            </div>
            {/* Limited (non-plus) tier → the fix path back to full Plus access. */}
            {isLimitedPlan && (
              <p className="text-xs text-orion-warning" data-testid="codex-limited-hint">
                Limited tier — run <code>codex login</code> in the Codex CLI for full Plus access.
              </p>
            )}
          </div>
        )}

        {/* Error → message + retry the sign-in. */}
        {state.kind === 'error' && (
          <div className="space-y-2">
            <p className="text-xs text-orion-error" role="alert">
              {state.detail}
            </p>
            <Button variant="default" size="sm" onClick={handleSignIn} data-testid="codex-signin">
              Sign in with ChatGPT
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}

// =============================================================================
// Main component
// =============================================================================

export function AiAccountsSection() {
  const { statuses, loading, refresh } = useCredentials();
  const [expandedSlug, setExpandedSlug] = useState<string | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);

  const toggleRow = useCallback((slug: string) => {
    setExpandedSlug((cur) => (cur === slug ? null : slug));
  }, []);

  const handleMutation = useCallback(() => {
    void refresh();
    setExpandedSlug(null);
  }, [refresh]);

  const configuredCount = useMemo(
    () =>
      ALL_PROVIDERS.filter((p) => deriveRowStatus(statuses[p.slug]).key === 'configured').length,
    [statuses],
  );

  const MoreChevron = moreOpen ? ChevronDown : ChevronRight;

  return (
    <div className="space-y-8">
      {/* Intro */}
      <div>
        <p className="text-sm text-orion-fg">Choose how you pay for each provider.</p>
        <p className="text-xs text-orion-fg-muted mt-1">
          {loading
            ? 'Loading…'
            : `${configuredCount} of ${ALL_PROVIDERS.length} providers connected.`}
        </p>
      </div>

      {/* Provider rows */}
      <div>
        <SectionDivider title="Providers" />
        <div className="border-t border-orion-border-muted">
          {MAIN_PROVIDERS.map((provider) => (
            <ProviderRow
              key={provider.slug}
              provider={provider}
              status={statuses[provider.slug]}
              expanded={expandedSlug === provider.slug}
              onToggle={() => toggleRow(provider.slug)}
              onSaved={handleMutation}
              onRemoved={handleMutation}
            />
          ))}

          {/* "More providers" expandable row */}
          <div className="border-b border-orion-border-muted last:border-b-0">
            <button
              type="button"
              onClick={() => setMoreOpen((o) => !o)}
              aria-expanded={moreOpen}
              data-testid="ai-account-more-providers"
              className="w-full flex items-center gap-3 py-4 px-1 text-left hover:bg-orion-gold/[0.04] transition-colors duration-100"
            >
              <span className="text-sm font-medium text-orion-fg">More providers</span>
              <span className="text-xs text-orion-fg-muted">({MORE_PROVIDERS.length})</span>
              <MoreChevron className="w-4 h-4 text-orion-fg-muted shrink-0 ml-auto" />
            </button>

            {moreOpen && (
              <div className="border-t border-orion-border-muted">
                {MORE_PROVIDERS.map((provider) => (
                  <ProviderRow
                    key={provider.slug}
                    provider={provider}
                    status={statuses[provider.slug]}
                    expanded={expandedSlug === provider.slug}
                    onToggle={() => toggleRow(provider.slug)}
                    onSaved={handleMutation}
                    onRemoved={handleMutation}
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Anthropic "Sign in with Anthropic" — OAuth-only, Claude Pro/Max subscription */}
      <AnthropicOAuthCard />

      {/* VAL-006: Codex "Sign in with ChatGPT" — OAuth-only, ChatGPT subscription */}
      <CodexCard />

      {/* VAL-032: credential audit log activity */}
      <ActivitySection />

      {/* Info note */}
      <div className="bg-orion-bg-tertiary px-4 py-3">
        <p className="text-xs text-orion-fg-muted leading-relaxed">
          With your own key, requests bill directly to that provider. Leave a provider on Orion
          Credits to keep paying through your Orion account. Keys are stored in your operating
          system keychain — never logged.
        </p>
      </div>
    </div>
  );
}
