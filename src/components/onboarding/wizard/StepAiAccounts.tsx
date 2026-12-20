'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui';
import { credentialsListStatus } from '@/lib/ipc/credentials';
import { anthropicOAuthStatus } from '@/lib/ipc/anthropic-oauth';
import { codexOAuthStatus } from '@/lib/ipc/codex-oauth';
import { cn } from '@/lib/utils';
import type { WizardStepProps } from './types';

async function hasExistingAiAccount(): Promise<boolean> {
  const [statuses, anthropic, codex] = await Promise.all([
    credentialsListStatus().catch(() => []),
    anthropicOAuthStatus().catch(() => ({ connected: false })),
    codexOAuthStatus().catch(() => ({ connected: false })),
  ]);
  return (
    anthropic.connected ||
    codex.connected ||
    statuses.some(
      (status) =>
        (status.provider === 'anthropic' || status.provider === 'openai') &&
        status.configured &&
        status.credentialSource === 'byok',
    )
  );
}

export function StepAiAccounts({ state, onAdvance }: WizardStepProps) {
  const hasPersistedChoice = state.ai_choice === 'credits' || state.ai_choice === 'byok';
  const [choice, setChoice] = useState<'credits' | 'byok'>(() => state.ai_choice ?? 'byok');
  const [checkingAccounts, setCheckingAccounts] = useState(!hasPersistedChoice);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (state.ai_choice) {
        setChoice(state.ai_choice);
        setCheckingAccounts(false);
        return;
      }
      setCheckingAccounts(true);
      try {
        await hasExistingAiAccount();
        if (!cancelled) {
          setChoice('byok');
        }
      } finally {
        if (!cancelled) setCheckingAccounts(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [state.ai_choice]);

  const submit = async (nextChoice: 'credits' | 'byok') => {
    setBusy(true);
    try {
      await onAdvance({ ai_choice: nextChoice });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-7">
      <div className="space-y-3">
        <h2 className="text-3xl font-medium text-orion-fg">How should Orion run models?</h2>
        <p className="text-sm leading-6 text-orion-fg-muted">
          Connect your own AI accounts (API keys or Claude/ChatGPT subscriptions), or configure local models with Ollama later.
        </p>
        {checkingAccounts && (
          <p className="text-xs text-orion-fg-muted">
            Checking for connected Anthropic and OpenAI accounts…
          </p>
        )}
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <button
          type="button"
          disabled={checkingAccounts || busy}
          onClick={() => setChoice('byok')}
          className={cn(
            'min-h-44 rounded-card border bg-orion-bg-secondary p-5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60',
            choice === 'byok' ? 'border-orion-gold' : 'border-orion-border hover:border-orion-border-strong',
          )}
        >
          <div className="mb-4 inline-flex rounded-pill bg-orion-gold/15 px-2.5 py-1 text-[11px] font-medium text-orion-gold">
            Recommended
          </div>
          <h3 className="text-base font-medium text-orion-fg">Connect your own accounts</h3>
          <p className="mt-2 text-sm leading-6 text-orion-fg-muted">
            Sign in with Claude or ChatGPT, or paste an API key. Secrets stay in your OS keychain.
          </p>
          <div className="mt-4 flex gap-2">
            <span className="rounded-pill border border-orion-border px-2.5 py-1 text-xs text-orion-fg-muted">
              Anthropic
            </span>
            <span className="rounded-pill border border-orion-border px-2.5 py-1 text-xs text-orion-fg-muted">
              OpenAI
            </span>
          </div>
        </button>

        <button
          type="button"
          disabled={checkingAccounts || busy}
          onClick={() => setChoice('credits')}
          className={cn(
            'min-h-44 rounded-card border bg-orion-bg-secondary p-5 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60',
            choice === 'credits' ? 'border-orion-gold' : 'border-orion-border hover:border-orion-border-strong',
          )}
        >
          <h3 className="text-base font-medium text-orion-fg">Local models / Set up later</h3>
          <p className="mt-2 text-sm leading-6 text-orion-fg-muted">
            Skip provider setup for now and use local Ollama models or add API keys anytime in Settings → AI Accounts.
          </p>
        </button>
      </div>

      <div className="flex items-center justify-between">
        <Button type="button" variant="tertiary" className="rounded-card" onClick={() => void submit('credits')} disabled={checkingAccounts || busy}>
          Decide later
        </Button>
        <Button type="button" className="rounded-card" onClick={() => void submit(choice)} disabled={checkingAccounts || busy}>
          Continue
        </Button>
      </div>
    </div>
  );
}
