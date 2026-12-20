'use client';

import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { useOnboardingTourStore } from '@/stores/onboardingTourStore';
import {
  migrateOnboardingStateIfNeeded,
  readOnboardingState,
} from '@/lib/onboarding/state-api';
import type { OnboardingState } from '@/lib/onboarding/state-schema';
import { OnboardingWizard } from './wizard/OnboardingWizard';

type FlowStep = 'loading' | 'wizard' | 'done';

interface OnboardingGateProps {
  children: ReactNode;
}

function hasCanonicalProgress(state: OnboardingState): boolean {
  return (
    state.completed_steps.length > 0 ||
    Boolean(state.started_at) ||
    Boolean(state.last_card_seen) ||
    Boolean(state.user_name) ||
    Boolean(state.ai_choice) ||
    Boolean(state.theme_chosen)
  );
}

/**
 * Gates the main app behind first-run onboarding. `onboarding_state` is the
 * canonical v4 source; the legacy tour store is kept as a compatibility mirror.
 */
export default function OnboardingGate({ children }: OnboardingGateProps) {
  const [step, setStep] = useState<FlowStep>('loading');
  const handleDone = useCallback(() => setStep('done'), []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const tour = useOnboardingTourStore.getState();
        await tour.hydrate();
        if (cancelled) return;

        await migrateOnboardingStateIfNeeded();
        if (cancelled) return;

        const state = await readOnboardingState();
        if (cancelled) return;

        const latestTour = useOnboardingTourStore.getState();
        const stateDone = state.completed_steps.includes('done') || Boolean(state.completed_at);
        const stateSkipped = state.skipped;

        if (stateDone) {
          latestTour.markWelcomeShown();
          latestTour.completeOnboarding();
          setStep('done');
          return;
        }

        if (stateSkipped) {
          latestTour.skipTour();
          setStep('done');
          return;
        }

        if (hasCanonicalProgress(state)) {
          setStep('wizard');
          return;
        }

        const { isSeeded, isComplete, isSkipped, welcomeShown } = latestTour;
        setStep(!isSeeded || isComplete || isSkipped || welcomeShown ? 'done' : 'wizard');
      } catch {
        if (!cancelled) setStep('done');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (step === 'loading') {
    return <div className="fixed inset-0 z-50 bg-orion-bg" />;
  }

  if (step === 'wizard') {
    return <OnboardingWizard onDone={handleDone} />;
  }

  return <>{children}</>;
}
