'use client';

import type { OnboardingState } from '@/lib/onboarding/state-schema';

export type WizardStep = 'name' | 'ai_accounts' | 'connect_verify' | 'appearance' | 'ready';

export const STEP_DISPLAY: Record<WizardStep, number> = {
  name: 2,
  ai_accounts: 3,
  connect_verify: 3,
  appearance: 4,
  ready: 5,
};

export const STEP_LABEL: Record<WizardStep, string> = {
  name: 'Name',
  ai_accounts: 'AI accounts',
  connect_verify: 'Connect & verify',
  appearance: 'Appearance',
  ready: 'Ready',
};

export interface WizardStepProps {
  state: OnboardingState;
  onAdvance: (partial?: Partial<OnboardingState>) => Promise<void>;
}
