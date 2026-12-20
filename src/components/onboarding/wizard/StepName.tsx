'use client';

import { FormEvent, useEffect, useState } from 'react';
import { Button } from '@/components/ui';
import { getPreference, PREFERENCE_KEYS } from '@/lib/ipc/preferences';
import { useAuthStore } from '@/stores/authStore';
import { useOnboardingTourStore } from '@/stores/onboardingTourStore';
import type { WizardStepProps } from './types';

export function StepName({ onAdvance }: WizardStepProps) {
  const authUser = useAuthStore((s) => s.user);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const stored = await getPreference(PREFERENCE_KEYS.DISPLAY_NAME).catch(() => null);
      const fallback = authUser?.displayName?.split(' ')[0]?.trim() ?? '';
      if (!cancelled) setName((stored?.trim() || fallback).trim());
    })();
    return () => {
      cancelled = true;
    };
  }, [authUser?.displayName]);

  const submit = async (writeName: boolean) => {
    setBusy(true);
    try {
      const trimmed = name.trim();
      if (writeName && trimmed) {
        useOnboardingTourStore.getState().setDisplayName(trimmed);
        await onAdvance({ user_name: trimmed });
      } else {
        await onAdvance();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    void submit(true);
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-7">
      <div className="space-y-3">
        <h2 className="text-3xl font-medium text-orion-fg">What should Orion Agent call you?</h2>
        <p className="text-sm leading-6 text-orion-fg-muted">
          Personalizes your local second-brain workspace and vault profile.
        </p>
      </div>

      <input
        aria-label="Your name"
        autoFocus
        value={name}
        onChange={(event) => setName(event.target.value)}
        placeholder="Your name"
        className="h-12 w-full border border-orion-border bg-orion-bg px-4 text-base text-orion-fg outline-hidden transition-colors placeholder:text-orion-fg-muted focus:border-orion-gold focus-visible:ring-2 focus-visible:ring-orion-gold focus-visible:ring-offset-2 focus-visible:ring-offset-orion-bg"
      />

      <div className="flex items-center justify-between">
        <Button type="button" variant="tertiary" className="h-11" onClick={() => void submit(false)} disabled={busy}>
          I'll decide later
        </Button>
        <Button type="submit" className="h-11" disabled={busy || !name.trim()}>
          Continue
        </Button>
      </div>
    </form>
  );
}
