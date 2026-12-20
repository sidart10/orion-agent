'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import type { UnlistenFn } from '@tauri-apps/api/event';
import { Button } from '@/components/ui';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  credentialsDelete,
  credentialsListStatus,
  credentialsSet,
  credentialsVerify,
  subscribeToCredentialRestartEvents,
  type ProviderStatusView,
} from '@/lib/ipc/credentials';
import {
  anthropicOAuthCancel,
  anthropicOAuthDisconnect,
  anthropicOAuthLogin,
  anthropicOAuthStatus,
  subscribeAnthropicOAuthEvents,
} from '@/lib/ipc/anthropic-oauth';
import {
  codexOAuthCancel,
  codexOAuthDisconnect,
  codexOAuthLogin,
  codexOAuthStatus,
  subscribeCodexOAuthEvents,
  type CodexStatus,
} from '@/lib/ipc/codex-oauth';
import { logger } from '@/lib/logger';
import { cn } from '@/lib/utils';
import type { WizardStepProps } from './types';

const ANTHROPIC_OAUTH_PREFIX = 'sk-ant-oat01-';
const ANTHROPIC_OAUTH_REJECT_MESSAGE =
  'OAuth tokens are not supported - paste an API key from console.anthropic.com';

type OAuthState =
  | { kind: 'loading' }
  | { kind: 'disconnected' }
  | { kind: 'pending'; message: string }
  | { kind: 'connected'; detail: string }
  | { kind: 'error'; detail: string };

function isByokConnected(status: ProviderStatusView | undefined): boolean {
  return status?.configured === true && status.credentialSource === 'byok';
}

function providerStatus(statuses: ProviderStatusView[], provider: 'anthropic' | 'openai') {
  return statuses.find((status) => status.provider === provider);
}

function formatCodexDetail(status: CodexStatus): string {
  if (!status.connected) return 'ChatGPT account';
  const plan = status.planType ? status.planType.charAt(0).toUpperCase() + status.planType.slice(1) : null;
  const source = status.source === 'codex-cli' ? 'Codex CLI' : status.source === 'in-app' ? 'in-app login' : null;
  return [plan, source && `via ${source}`].filter(Boolean).join(' · ') || 'ChatGPT account';
}

function ConfirmSourceDialog({
  provider,
  open,
  busy,
  onCancel,
  onConfirm,
}: {
  provider: string;
  open: boolean;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => !next && !busy && onCancel()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Save your {provider} API key?</DialogTitle>
          <DialogDescription>
            Requests will be sent directly to {provider} using your own key stored in your OS keychain.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter className="gap-2 sm:gap-0">
          <Button variant="tertiary" size="sm" className="rounded-card" onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
          <Button size="sm" className="rounded-card" onClick={onConfirm} disabled={busy}>
            {busy ? 'Saving…' : 'Save key'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function KeyVerifyForm({
  provider,
  label,
  onSaved,
}: {
  provider: 'anthropic' | 'openai';
  label: string;
  onSaved: () => void;
}) {
  const [secret, setSecret] = useState('');
  const [verify, setVerify] = useState<'idle' | 'verifying' | 'verified' | 'rejected'>('idle');
  const [detail, setDetail] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [restarting, setRestarting] = useState(false);

  useEffect(() => {
    let unlisten: UnlistenFn | null = null;
    void subscribeToCredentialRestartEvents({
      onRestarting: () => setRestarting(true),
      onRestarted: () => setRestarting(false),
    }).then((fn) => {
      unlisten = fn;
    }).catch(() => {});
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  const oauthRejected = provider === 'anthropic' && secret.startsWith(ANTHROPIC_OAUTH_PREFIX);
  const canVerify = secret.trim().length > 0 && !oauthRejected && verify !== 'verifying' && !saving;

  const runVerify = async () => {
    if (!canVerify) return;
    setVerify('verifying');
    setDetail(null);
    try {
      const result = await credentialsVerify(provider, secret);
      if (result.valid) {
        setVerify('verified');
        setDetail(result.detail);
      } else {
        setVerify('rejected');
        setDetail(result.detail || 'That key was rejected by the provider.');
      }
    } catch (err) {
      logger.warn('[OnboardingWizard] credential verify failed', err);
      setVerify('idle');
      setDetail("Couldn't verify - check your connection and try again.");
    }
  };

  const save = async () => {
    setSaving(true);
    try {
      await credentialsSet(provider, secret);
      setSecret('');
      setVerify('idle');
      setDetail(null);
      setConfirm(false);
      onSaved();
    } catch (err) {
      logger.warn('[OnboardingWizard] credential save failed', err);
      setDetail("Couldn't save the key - please try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-2">
      <div className="flex gap-2">
        <input
          value={secret}
          onChange={(event) => {
            setSecret(event.target.value);
            setVerify('idle');
            setDetail(null);
          }}
          type="password"
          placeholder={`Paste your ${label} API key`}
          className="h-9 min-w-0 flex-1 rounded-card border border-orion-border bg-orion-bg-tertiary px-3 text-sm text-orion-fg outline-hidden transition-colors focus:border-orion-gold placeholder:text-orion-fg-faint"
        />
        <Button type="button" variant="secondary" size="sm" className="rounded-card" onClick={() => void runVerify()} disabled={!canVerify}>
          {verify === 'verifying' ? 'Verifying…' : 'Verify'}
        </Button>
        <Button type="button" size="sm" className="rounded-card" onClick={() => setConfirm(true)} disabled={verify !== 'verified' || saving}>
          {saving ? 'Saving…' : 'Save'}
        </Button>
      </div>
      {oauthRejected && <p className="text-xs text-orion-error">{ANTHROPIC_OAUTH_REJECT_MESSAGE}</p>}
      {!oauthRejected && verify === 'verified' && (
        <p className="text-xs text-orion-success">Key verified - click Save to use it.</p>
      )}
      {!oauthRejected && detail && verify !== 'verified' && (
        <p className={cn('text-xs', verify === 'rejected' ? 'text-orion-error' : 'text-orion-fg-muted')}>
          {detail}
        </p>
      )}
      {restarting && <p className="text-xs text-orion-fg-muted">Reconnecting Orion services…</p>}
      <ConfirmSourceDialog
        provider={label}
        open={confirm}
        busy={saving}
        onCancel={() => setConfirm(false)}
        onConfirm={() => void save()}
      />
    </div>
  );
}

function AnthropicOAuthButton({ onConnected }: { onConnected: () => void }) {
  const [state, setState] = useState<OAuthState>({ kind: 'loading' });
  const onConnectedRef = useRef(onConnected);
  const notifiedRef = useRef(false);

  useEffect(() => {
    onConnectedRef.current = onConnected;
  }, [onConnected]);

  useEffect(() => {
    let cancelled = false;
    let unlisten: UnlistenFn | undefined;
    void (async () => {
      unlisten = await subscribeAnthropicOAuthEvents({
        onProgress: ({ message }) => setState({ kind: 'pending', message: message || 'Waiting for browser…' }),
        onComplete: ({ success }) => {
          if (success) {
            setState({ kind: 'connected', detail: 'Claude account' });
            if (!notifiedRef.current) {
              notifiedRef.current = true;
              onConnectedRef.current();
            }
          } else {
            setState({ kind: 'error', detail: "Sign-in didn't complete. Paste a key instead, or try again." });
          }
        },
        onError: ({ message }) => setState({ kind: 'error', detail: message || "Sign-in didn't complete. Paste a key instead, or try again." }),
        onDisconnected: () => {
          notifiedRef.current = false;
          setState({ kind: 'disconnected' });
        },
      });
      const status = await anthropicOAuthStatus().catch(() => ({ connected: false }));
      if (!cancelled) {
        setState(status.connected ? { kind: 'connected', detail: 'Claude account' } : { kind: 'disconnected' });
        if (!status.connected) notifiedRef.current = false;
      }
    })();
    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, []);

  if (state.kind === 'connected') return <StatusPill label={`Connected · ${state.detail}`} />;
  if (state.kind === 'pending') {
    return (
      <div className="flex items-center gap-2">
        <span className="text-xs text-orion-fg-muted">{state.message}</span>
        <Button variant="tertiary" size="sm" className="rounded-card" onClick={() => void anthropicOAuthCancel()}>
          Cancel
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <Button size="sm" className="rounded-card" onClick={() => {
        setState({ kind: 'pending', message: 'Waiting for browser…' });
        void anthropicOAuthLogin().catch(() => setState({ kind: 'error', detail: "Couldn't start sign-in. Paste a key instead, or try again." }));
      }}>
        Sign in with Claude
      </Button>
      {state.kind === 'error' && <p className="text-xs text-orion-error">{state.detail}</p>}
    </div>
  );
}

function CodexOAuthButton({ onConnected }: { onConnected: () => void }) {
  const [state, setState] = useState<OAuthState>({ kind: 'loading' });
  const onConnectedRef = useRef(onConnected);
  const notifiedRef = useRef(false);

  useEffect(() => {
    onConnectedRef.current = onConnected;
  }, [onConnected]);

  const refresh = useCallback(async (notifyConnected = false) => {
    const status = await codexOAuthStatus().catch(() => ({ connected: false }));
    if (status.connected) {
      setState({ kind: 'connected', detail: formatCodexDetail(status) });
      if (notifyConnected && !notifiedRef.current) {
        notifiedRef.current = true;
        onConnectedRef.current();
      }
    } else {
      notifiedRef.current = false;
      setState({ kind: 'disconnected' });
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    let unlisten: UnlistenFn | undefined;
    void (async () => {
      unlisten = await subscribeCodexOAuthEvents({
        onProgress: ({ message }) => setState({ kind: 'pending', message: message || 'Waiting for browser…' }),
        onComplete: ({ success }) => {
          if (success) {
            void refresh(true);
          } else {
            setState({ kind: 'error', detail: "Sign-in didn't complete. Paste a key instead, or try again." });
          }
        },
        onError: ({ message }) => setState({ kind: 'error', detail: message || "Sign-in didn't complete. Paste a key instead, or try again." }),
        onDisconnected: () => {
          notifiedRef.current = false;
          setState({ kind: 'disconnected' });
        },
      });
      if (!cancelled) await refresh();
    })();
    return () => {
      cancelled = true;
      if (unlisten) unlisten();
    };
  }, [refresh]);

  if (state.kind === 'connected') return <StatusPill label={`Connected · ${state.detail}`} />;
  if (state.kind === 'pending') {
    return (
      <div className="flex items-center gap-2">
        <span className="text-xs text-orion-fg-muted">{state.message}</span>
        <Button variant="tertiary" size="sm" className="rounded-card" onClick={() => void codexOAuthCancel()}>
          Cancel
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      <Button size="sm" className="rounded-card" onClick={() => {
        setState({ kind: 'pending', message: 'Waiting for browser…' });
        void codexOAuthLogin().catch(() => setState({ kind: 'error', detail: "Couldn't start sign-in. Paste a key instead, or try again." }));
      }}>
        Sign in with ChatGPT
      </Button>
      {state.kind === 'error' && <p className="text-xs text-orion-error">{state.detail}</p>}
    </div>
  );
}

function StatusPill({ label }: { label: string }) {
  return (
    <span className="inline-flex items-center rounded-pill bg-orion-success/20 px-2.5 py-1 text-xs font-medium text-orion-success">
      {label}
    </span>
  );
}

function ProviderBlock({
  provider,
  title,
  description,
  byokStatus,
  oauth,
  onRefresh,
}: {
  provider: 'anthropic' | 'openai';
  title: string;
  description: string;
  byokStatus: ProviderStatusView | undefined;
  oauth: ReactNode;
  onRefresh: () => void;
}) {
  const connected = isByokConnected(byokStatus);
  return (
    <div className="rounded-card border border-orion-border bg-orion-bg-secondary p-4">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <h3 className="text-sm font-medium text-orion-fg">{title}</h3>
          <p className="mt-1 text-xs leading-5 text-orion-fg-muted">{description}</p>
        </div>
        {connected ? <StatusPill label={`Connected · ${byokStatus?.maskedPreview ?? 'API key'}`} /> : oauth}
      </div>
      {!connected && (
        <div className="mt-3 space-y-2">
          <div className="flex items-center gap-3">
            <span className="h-px flex-1 bg-orion-border-muted" />
            <span className="text-[10px] uppercase tracking-[0.12em] text-orion-fg-faint">or paste a key</span>
            <span className="h-px flex-1 bg-orion-border-muted" />
          </div>
          <KeyVerifyForm provider={provider} label={title} onSaved={onRefresh} />
        </div>
      )}
    </div>
  );
}

async function resetAiAccountsToCredits(): Promise<void> {
  await Promise.all([
    credentialsDelete('anthropic'),
    credentialsDelete('openai'),
    anthropicOAuthDisconnect(),
    codexOAuthDisconnect(),
  ]);
}

export function StepConnectVerify({ onAdvance }: WizardStepProps) {
  const [statuses, setStatuses] = useState<ProviderStatusView[]>([]);
  const [oauthConnected, setOauthConnected] = useState({ anthropic: false, openai: false });
  const [busy, setBusy] = useState(false);
  const [routingError, setRoutingError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const [next, anthropic, codex] = await Promise.all([
      credentialsListStatus().catch(() => []),
      anthropicOAuthStatus().catch(() => ({ connected: false })),
      codexOAuthStatus().catch(() => ({ connected: false })),
    ]);
    setStatuses(next);
    setOauthConnected({ anthropic: anthropic.connected, openai: codex.connected });
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleAnthropicConnected = useCallback(() => {
    setOauthConnected((current) => ({ ...current, anthropic: true }));
    void refresh();
  }, [refresh]);

  const handleOpenAiConnected = useCallback(() => {
    setOauthConnected((current) => ({ ...current, openai: true }));
    void refresh();
  }, [refresh]);

  const anthropicStatus = providerStatus(statuses, 'anthropic');
  const openaiStatus = providerStatus(statuses, 'openai');
  const canContinue =
    isByokConnected(anthropicStatus) ||
    isByokConnected(openaiStatus) ||
    oauthConnected.anthropic ||
    oauthConnected.openai;

  const continueNext = async (choice: 'byok' | 'credits') => {
    setBusy(true);
    setRoutingError(null);
    try {
      if (choice === 'credits') {
        await resetAiAccountsToCredits();
      }
      await onAdvance({ ai_choice: choice });
    } catch (err) {
      logger.warn('[OnboardingWizard] account routing update failed', err);
      setRoutingError(
        choice === 'credits'
          ? "Couldn't reset the saved account. Disconnect it or try again."
          : "Couldn't continue. Please try again.",
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-7">
      <div className="space-y-3">
        <h2 className="text-3xl font-medium text-orion-fg">Connect your accounts</h2>
        <p className="text-sm leading-6 text-orion-fg-muted">
          Connect Anthropic or OpenAI with a subscription sign-in or a verified API key.
        </p>
      </div>

      <div className="grid gap-3">
        <ProviderBlock
          provider="anthropic"
          title="Anthropic"
          description="Sign in with Claude, or paste an API key from the Anthropic console."
          byokStatus={anthropicStatus}
          oauth={<AnthropicOAuthButton onConnected={handleAnthropicConnected} />}
          onRefresh={() => void refresh()}
        />
        <ProviderBlock
          provider="openai"
          title="OpenAI"
          description="Sign in with ChatGPT, or paste an API key from the OpenAI platform."
          byokStatus={openaiStatus}
          oauth={<CodexOAuthButton onConnected={handleOpenAiConnected} />}
          onRefresh={() => void refresh()}
        />
      </div>

      <div className="flex items-center justify-between">
        <Button variant="tertiary" className="rounded-card" onClick={() => void continueNext('credits')} disabled={busy}>
          Use credits instead
        </Button>
        <Button className="rounded-card" onClick={() => void continueNext('byok')} disabled={!canContinue || busy}>
          Continue
        </Button>
      </div>
      {routingError && <p className="text-xs text-orion-error">{routingError}</p>}
    </div>
  );
}
