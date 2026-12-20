'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { motion, useReducedMotion } from 'motion/react';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui';
import { useAuthStore } from '@/stores/authStore';
import { useLayoutStore } from '@/stores/layoutStore';
import { useOnboardingTourStore } from '@/stores/onboardingTourStore';
import { usePendingPromptStore } from '@/stores/pendingPromptStore';
import { useProjectStore } from '@/stores/projectStore';
import { useSessionStore, type ChatMessage } from '@/stores/sessionStore';
import { RECENT_SESSIONS_LIMIT } from '@/hooks/useSessionLoader';
import { createSession } from '@/lib/ipc/conversation';
import {
  defaultOnboardingState,
  type OnboardingState,
  type OnboardingStep,
} from '@/lib/onboarding/state-schema';
import {
  mergeOnboardingState,
  migrateOnboardingStateIfNeeded,
  readOnboardingState,
} from '@/lib/onboarding/state-api';
import { applyThemeToDocument, getCurrentThemeName, type ThemeName } from '@/lib/themes';
import { logger } from '@/lib/logger';
import { useThemeStore } from '@/stores/themeStore';
import { cn } from '@/lib/utils';
import { SkipConfirmDialog } from './SkipConfirmDialog';
import { StepName } from './StepName';
import { StepAiAccounts } from './StepAiAccounts';
import { StepConnectVerify } from './StepConnectVerify';
import { StepAppearance } from './StepAppearance';
import { StepReady } from './StepReady';
import { STEP_DISPLAY, STEP_LABEL, type WizardStep } from './types';

const COMPLETION_MARKER = 'orion-onboarding-complete';

function appendSteps(existing: OnboardingStep[], ...steps: OnboardingStep[]): OnboardingStep[] {
  const next = new Set(existing);
  for (const step of steps) next.add(step);
  return Array.from(next);
}

function resolveInitialStep(state: OnboardingState): WizardStep {
  const completed = new Set(state.completed_steps);
  if (!completed.has('name')) return 'name';
  if (!completed.has('ai_accounts')) return 'ai_accounts';
  if (state.ai_choice === 'byok' && !completed.has('connect_verify')) return 'connect_verify';
  if (!completed.has('appearance')) return 'appearance';
  return 'ready';
}

function fallbackPreviousStep(step: WizardStep, state: OnboardingState): WizardStep | null {
  if (step === 'name') return null;
  if (step === 'ai_accounts') return 'name';
  if (step === 'connect_verify') return 'ai_accounts';
  if (step === 'appearance') {
    return state.ai_choice === 'byok' && state.completed_steps.includes('connect_verify')
      ? 'connect_verify'
      : 'ai_accounts';
  }
  return 'appearance';
}

interface OnboardingWizardProps {
  onDone: () => void;
}

/**
 * v4 onboarding shell. Back navigation is local to the current wizard run, with
 * a persisted-state fallback for resumes.
 * The `/onboarding <name>` handoff assumes the default Claude engine slash-command
 * path; Pi uses a different `/skill:name` syntax.
 */
export function OnboardingWizard({ onDone }: OnboardingWizardProps) {
  const reduceMotion = useReducedMotion();
  const authUser = useAuthStore((s) => s.user);
  const isSignedIn = Boolean(authUser);
  const [state, setState] = useState<OnboardingState>(() => defaultOnboardingState());
  const [step, setStep] = useState<WizardStep | 'loading'>('loading');
  const [history, setHistory] = useState<WizardStep[]>([]);
  const [skipOpen, setSkipOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const initSeqRef = useRef(0);
  const completedRef = useRef(false);
  const restoreThemeRef = useRef<ThemeName | null>(null);

  const displayNumber = step === 'loading' ? 1 : STEP_DISPLAY[step];
  const progress = `${Math.min(displayNumber / 5, 1) * 100}%`;
  const previousStep = step === 'loading' ? null : history.at(-1) ?? fallbackPreviousStep(step, state);
  const canGoBack = step !== 'loading' && Boolean(previousStep);

  const createOnboardingSession = useCallback(async () => {
    const { sessionId, conversationId } = await createSession('adhoc');
    const now = new Date().toISOString();
    const newSession = {
      id: sessionId,
      displayName: 'Meet Orion',
      type: 'adhoc' as const,
      lastActive: now,
      messageCount: 0,
      conversationId,
      messages: [] as ChatMessage[],
    };
    const sessionStore = useSessionStore.getState();
    sessionStore.setActiveSession(newSession);
    const { messages: _, ...metadataOnly } = newSession;
    const recentSessions = sessionStore.recentSessions || [];
    sessionStore.setRecentSessions([
      metadataOnly,
      ...recentSessions.filter((session) => session.id !== sessionId).slice(0, RECENT_SESSIONS_LIMIT - 1),
    ]);
  }, []);

  const finish = useCallback(
    async (current: OnboardingState, seedPrompt: boolean) => {
      if (completedRef.current) return;
      completedRef.current = true;

      const displayName =
        current.user_name?.trim() ||
        useOnboardingTourStore.getState().displayName?.trim() ||
        authUser?.displayName?.split(' ')[0]?.trim() ||
        'there';

      if (seedPrompt) {
        try {
          await createOnboardingSession();
          usePendingPromptStore.getState().setPending({
            message: `/onboarding ${displayName}`,
            source: 'onboarding',
            autoSend: true,
          });
        } catch (err) {
          logger.warn('[OnboardingWizard] failed to create onboarding chat session', err);
        }
      }

      const tour = useOnboardingTourStore.getState();
      tour.markWelcomeShown();
      tour.completeOnboarding();
      if (typeof window !== 'undefined') {
        localStorage.setItem(COMPLETION_MARKER, '1');
      }
      useLayoutStore.getState().setViewMode('chat');
      useProjectStore.getState().exitProjectView();
      onDone();
    },
    [authUser?.displayName, createOnboardingSession, onDone],
  );

  const restorePersistedTheme = useCallback(() => {
    if (restoreThemeRef.current) {
      useThemeStore.getState().setTheme(restoreThemeRef.current);
      restoreThemeRef.current = null;
    }
  }, []);

  useEffect(() => {
    const seq = ++initSeqRef.current;
    let cancelled = false;

    const isCurrent = () => !cancelled && initSeqRef.current === seq;

    void (async () => {
      try {
        await migrateOnboardingStateIfNeeded();
        if (!isCurrent()) return;

        let next = await readOnboardingState();
        if (!isCurrent()) return;

        if (isSignedIn && !next.completed_steps.includes('sign_in')) {
          next = await mergeOnboardingState({
            completed_steps: appendSteps(next.completed_steps, 'sign_in'),
          });
          if (!isCurrent()) return;
        }

        if (next.completed_steps.includes('done')) {
          await finish(next, false);
          return;
        }

        const initial = resolveInitialStep(next);
        if (!isCurrent()) return;

        if (typeof window !== 'undefined' && initial !== 'ready') {
          restoreThemeRef.current = getCurrentThemeName();
        }

        if (typeof window !== 'undefined' && initial !== 'appearance' && initial !== 'ready') {
          applyThemeToDocument('obsidian', false);
        } else if (next.theme_chosen) {
          useThemeStore.getState().setTheme(next.theme_chosen as ThemeName);
        }

        if (!isCurrent()) return;
        setHistory([]);
        setState(next);
        setStep(initial);
      } catch {
        if (isCurrent()) setStep('name');
      }
    })();

    return () => {
      cancelled = true;
      restorePersistedTheme();
    };
  }, [finish, isSignedIn, restorePersistedTheme]);

  const goToStep = useCallback(
    (nextStep: WizardStep) => {
      if (step !== 'loading' && step !== nextStep) {
        setHistory((current) => [...current, step]);
      }
      setStep(nextStep);
    },
    [step],
  );

  const handleBack = useCallback(() => {
    if (!previousStep || busy) return;
    setHistory((current) => (current.length > 0 ? current.slice(0, -1) : current));
    setStep(previousStep);
  }, [busy, previousStep]);

  const commitAndGo = useCallback(
    async (completedStep: OnboardingStep, partial: Partial<OnboardingState>, nextStep: WizardStep) => {
      setBusy(true);
      try {
        const merged = await mergeOnboardingState({
          ...partial,
          completed_steps: appendSteps(state.completed_steps, completedStep),
        });
        setState(merged);
        goToStep(nextStep);
      } finally {
        setBusy(false);
      }
    },
    [goToStep, state.completed_steps],
  );

  const handleNameAdvance = useCallback(
    async (partial: Partial<OnboardingState> = {}) => {
      await commitAndGo('name', partial, 'ai_accounts');
    },
    [commitAndGo],
  );

  const handleAiAdvance = useCallback(
    async (partial: Partial<OnboardingState> = {}) => {
      const choice = partial.ai_choice ?? state.ai_choice;
      const completed = appendSteps(state.completed_steps, 'ai_accounts');
      if (choice === 'byok') {
        const merged = await mergeOnboardingState({
          ...partial,
          completed_steps: completed,
        });
        setState(merged);
        goToStep('connect_verify');
        return;
      }
      const merged = await mergeOnboardingState({
        ...partial,
        completed_steps: appendSteps(completed, 'connect_verify'),
      });
      setState(merged);
      goToStep('appearance');
    },
    [goToStep, state.ai_choice, state.completed_steps],
  );

  const handleConnectAdvance = useCallback(
    async (partial: Partial<OnboardingState> = {}) => {
      await commitAndGo('connect_verify', partial, 'appearance');
    },
    [commitAndGo],
  );

  const handleAppearanceAdvance = useCallback(
    async (partial: Partial<OnboardingState> = {}) => {
      restoreThemeRef.current = null;
      await commitAndGo('appearance', partial, 'ready');
    },
    [commitAndGo],
  );

  const handleMeetOrion = useCallback(
    async (partial: Partial<OnboardingState> = {}) => {
      setBusy(true);
      try {
        const merged = await mergeOnboardingState({
          ...partial,
          completed_steps: appendSteps(state.completed_steps, 'ready', 'done'),
          completed_at: new Date().toISOString(),
        });
        setState(merged);
        await finish(merged, true);
      } finally {
        setBusy(false);
      }
    },
    [finish, state.completed_steps],
  );

  const handleSkip = useCallback(async () => {
    setBusy(true);
    try {
      restorePersistedTheme();
      const merged = await mergeOnboardingState({ skipped: true });
      await finish(merged, false);
    } finally {
      setBusy(false);
    }
  }, [finish, restorePersistedTheme]);

  const stepNode = useMemo(() => {
    if (step === 'loading') return null;
    if (step === 'name') return <StepName state={state} onAdvance={handleNameAdvance} />;
    if (step === 'ai_accounts') {
      return <StepAiAccounts state={state} onAdvance={handleAiAdvance} />;
    }
    if (step === 'connect_verify') {
      return <StepConnectVerify state={state} onAdvance={handleConnectAdvance} />;
    }
    if (step === 'appearance') {
      return <StepAppearance state={state} onAdvance={handleAppearanceAdvance} />;
    }
    return <StepReady state={state} onAdvance={handleMeetOrion} busy={busy} />;
  }, [
    busy,
    handleAiAdvance,
    handleAppearanceAdvance,
    handleConnectAdvance,
    handleMeetOrion,
    handleNameAdvance,
    state,
    step,
  ]);

  return (
    <div className="fixed inset-0 z-50 bg-orion-bg text-orion-fg">
      <div className="h-full w-full overflow-y-auto">
        <div className="mx-auto flex min-h-full w-full max-w-5xl flex-col px-6 py-6 sm:px-8">
          <div className="h-1 w-full overflow-hidden bg-orion-border-muted">
            <div className="h-full bg-orion-gold transition-[width] duration-300" style={{ width: progress }} />
          </div>

          <div className="flex items-center justify-between py-5">
            <div className="flex items-center gap-3">
              {canGoBack ? (
                <button
                  type="button"
                  onClick={handleBack}
                  disabled={busy}
                  className="inline-flex h-9 items-center gap-1.5 border border-orion-border bg-orion-bg-tertiary px-3 text-[11px] font-medium text-orion-fg-muted transition-colors hover:border-orion-gold/50 hover:text-orion-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-orion-gold focus-visible:ring-offset-2 focus-visible:ring-offset-orion-bg disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  Back
                </button>
              ) : null}
              <div className="space-y-1">
                <p className="text-[11px] uppercase tracking-[0.14em] text-orion-fg-muted">
                  {step === 'loading' ? 'Preparing setup' : `${displayNumber} of 5`}
                </p>
                <h1 className="text-lg font-medium text-orion-fg">
                  {step === 'loading' ? 'Orion setup' : STEP_LABEL[step]}
                </h1>
              </div>
            </div>
            {step !== 'loading' && step !== 'ready' && (
              <button
                type="button"
                onClick={() => setSkipOpen(true)}
                disabled={busy}
                className="inline-flex h-9 items-center border border-transparent px-3 text-[11px] font-medium text-orion-fg-muted transition-colors hover:border-orion-border hover:bg-orion-bg-tertiary hover:text-orion-fg focus:outline-hidden focus-visible:ring-2 focus-visible:ring-orion-gold focus-visible:ring-offset-2 focus-visible:ring-offset-orion-bg disabled:cursor-not-allowed disabled:opacity-50"
              >
                Skip setup
              </button>
            )}
          </div>

          <div className="flex flex-1 items-center justify-center py-8">
            {step === 'loading' ? (
              <div className="text-sm text-orion-fg-muted">Preparing setup…</div>
            ) : (
              <motion.div
                key={step}
                initial={reduceMotion ? false : { opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={reduceMotion ? { duration: 0 } : { duration: 0.18, ease: [0.2, 0, 0, 1] }}
                className={cn('w-full', step === 'connect_verify' ? 'max-w-3xl' : 'max-w-2xl')}
              >
                {stepNode}
              </motion.div>
            )}
          </div>
        </div>
      </div>

      <SkipConfirmDialog
        open={skipOpen}
        busy={busy}
        onCancel={() => setSkipOpen(false)}
        onConfirm={handleSkip}
      />
    </div>
  );
}
