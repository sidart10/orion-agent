import { StrictMode, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { OnboardingWizard } from '@/components/onboarding/wizard/OnboardingWizard';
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
import { anthropicOAuthStatus } from '@/lib/ipc/anthropic-oauth';

const mocks = vi.hoisted(() => ({
  setTheme: vi.fn(),
  setViewMode: vi.fn(),
  exitProjectView: vi.fn(),
  markWelcomeShown: vi.fn(),
  completeOnboarding: vi.fn(),
  setPending: vi.fn(),
  setActiveSession: vi.fn(),
  setRecentSessions: vi.fn(),
  createSession: vi.fn(),
  applyThemeToDocument: vi.fn(),
  getCurrentThemeName: vi.fn(),
}));

vi.mock('motion/react', () => ({
  motion: {
    div: ({ children, ...props }: { children: ReactNode }) => <div {...props}>{children}</div>,
  },
  useReducedMotion: () => true,
}));

vi.mock('@/components/ui', () => ({
  Button: ({
    children,
    variant: _variant,
    size: _size,
    ...props
  }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: string; size?: string }) => (
    <button {...props}>{children}</button>
  ),
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: (selector: (state: { user: { displayName: string } }) => unknown) =>
    selector({ user: { displayName: 'Sid Test' } }),
}));

vi.mock('@/stores/layoutStore', () => ({
  useLayoutStore: {
    getState: () => ({ setViewMode: mocks.setViewMode }),
  },
}));

vi.mock('@/stores/projectStore', () => ({
  useProjectStore: {
    getState: () => ({ exitProjectView: mocks.exitProjectView }),
  },
}));

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: {
    getState: () => ({
      recentSessions: [],
      setActiveSession: mocks.setActiveSession,
      setRecentSessions: mocks.setRecentSessions,
    }),
  },
}));

vi.mock('@/hooks/useSessionLoader', () => ({
  RECENT_SESSIONS_LIMIT: 50,
}));

vi.mock('@/lib/ipc/conversation', () => ({
  createSession: mocks.createSession,
}));

vi.mock('@/stores/onboardingTourStore', () => ({
  useOnboardingTourStore: {
    getState: () => ({
      displayName: null,
      markWelcomeShown: mocks.markWelcomeShown,
      completeOnboarding: mocks.completeOnboarding,
    }),
  },
}));

vi.mock('@/stores/pendingPromptStore', () => ({
  usePendingPromptStore: {
    getState: () => ({ setPending: mocks.setPending }),
  },
}));

vi.mock('@/stores/themeStore', () => ({
  useThemeStore: {
    getState: () => ({ setTheme: mocks.setTheme }),
  },
}));

vi.mock('@/lib/themes', () => ({
  applyThemeToDocument: mocks.applyThemeToDocument,
  getCurrentThemeName: mocks.getCurrentThemeName,
}));

vi.mock('@/lib/logger', () => ({
  logger: {
    warn: vi.fn(),
  },
}));

vi.mock('@/lib/ipc/credentials', () => ({
  credentialsListStatus: vi.fn().mockResolvedValue([]),
}));

vi.mock('@/lib/ipc/anthropic-oauth', () => ({
  anthropicOAuthStatus: vi.fn().mockResolvedValue({ connected: false }),
}));

vi.mock('@/lib/ipc/codex-oauth', () => ({
  codexOAuthStatus: vi.fn().mockResolvedValue({ connected: false }),
}));

vi.mock('@/lib/onboarding/state-api', () => ({
  migrateOnboardingStateIfNeeded: vi.fn(),
  readOnboardingState: vi.fn(),
  mergeOnboardingState: vi.fn(),
}));

vi.mock('@/components/onboarding/wizard/StepName', () => ({
  StepName: () => <div data-testid="step-name">Name step</div>,
}));

vi.mock('@/components/onboarding/wizard/StepAiAccounts', () => ({
  StepAiAccounts: () => <div data-testid="step-ai-accounts">AI accounts step</div>,
}));

vi.mock('@/components/onboarding/wizard/StepConnectVerify', () => ({
  StepConnectVerify: () => <div data-testid="step-connect-verify">Connect step</div>,
}));

vi.mock('@/components/onboarding/wizard/StepAppearance', () => ({
  StepAppearance: () => <div data-testid="step-appearance">Appearance step</div>,
}));

vi.mock('@/components/onboarding/wizard/StepReady', () => ({
  StepReady: ({ onAdvance, busy }: { onAdvance: () => void; busy: boolean }) => (
    <button data-testid="step-ready" onClick={() => onAdvance()} disabled={busy}>
      Meet Orion
    </button>
  ),
}));

vi.mock('@/components/onboarding/wizard/SkipConfirmDialog', () => ({
  SkipConfirmDialog: () => null,
}));

function stateWith(partial: Partial<OnboardingState>): OnboardingState {
  return { ...defaultOnboardingState(), ...partial };
}

describe('OnboardingWizard', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    vi.mocked(migrateOnboardingStateIfNeeded).mockResolvedValue(undefined);
    vi.mocked(readOnboardingState).mockResolvedValue(stateWith({ completed_steps: [] }));
    mocks.getCurrentThemeName.mockReturnValue('parchment');
    mocks.createSession.mockResolvedValue({
      sessionId: 'onboarding-session',
      conversationId: 'onboarding-conversation',
    });
    vi.mocked(mergeOnboardingState).mockImplementation(async (partial) =>
      stateWith({
        completed_steps: (partial.completed_steps ?? []).filter(
          (step): step is OnboardingStep => typeof step === 'string',
        ),
      }),
    );
  });

  it('exits the loading shell under React StrictMode', async () => {
    render(
      <StrictMode>
        <OnboardingWizard onDone={vi.fn()} />
      </StrictMode>,
    );

    expect(await screen.findByTestId('step-name')).toBeInTheDocument();
    expect(screen.queryByText(/Preparing setup/)).not.toBeInTheDocument();
  });

  it('uses sharp shell chrome and visible keyboard focus on skip controls', async () => {
    const { container } = render(<OnboardingWizard onDone={vi.fn()} />);

    expect(await screen.findByTestId('step-name')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /skip setup/i })).toHaveClass(
      'focus-visible:ring-orion-gold',
    );
    expect(container.innerHTML).not.toContain('rounded-pill');
  });

  it('goes back from a resumed appearance step to AI accounts', async () => {
    vi.mocked(readOnboardingState).mockResolvedValue(
      stateWith({
        ai_choice: 'credits',
        completed_steps: ['sign_in', 'name', 'ai_accounts', 'connect_verify'],
      }),
    );

    render(<OnboardingWizard onDone={vi.fn()} />);

    expect(await screen.findByTestId('step-appearance')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /back/i }));

    expect(await screen.findByTestId('step-ai-accounts')).toBeInTheDocument();
  });

  it('resumes BYOK setup at connect verify even when a provider is already connected', async () => {
    vi.mocked(anthropicOAuthStatus).mockResolvedValue({ connected: true });
    vi.mocked(readOnboardingState).mockResolvedValue(
      stateWith({
        ai_choice: 'byok',
        completed_steps: ['sign_in', 'name', 'ai_accounts'],
      }),
    );

    render(<OnboardingWizard onDone={vi.fn()} />);

    expect(await screen.findByTestId('step-connect-verify')).toBeInTheDocument();
    expect(screen.queryByTestId('step-appearance')).not.toBeInTheDocument();
  });

  it('creates a dedicated Meet Orion session before seeding the auto-send prompt', async () => {
    vi.mocked(readOnboardingState).mockResolvedValue(
      stateWith({
        completed_steps: ['sign_in', 'name', 'ai_accounts', 'connect_verify', 'appearance'],
      }),
    );

    render(<OnboardingWizard onDone={vi.fn()} />);

    fireEvent.click(await screen.findByTestId('step-ready'));

    await waitFor(() => expect(mocks.createSession).toHaveBeenCalledWith('adhoc'));
    await waitFor(() =>
      expect(mocks.setActiveSession).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'onboarding-session',
          conversationId: 'onboarding-conversation',
          displayName: 'Meet Orion',
          messages: [],
        }),
      ),
    );
    expect(mocks.setPending).toHaveBeenCalledWith({
      message: '/onboarding Sid',
      source: 'onboarding',
      autoSend: true,
    });
    expect(mocks.setActiveSession.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.setPending.mock.invocationCallOrder[0],
    );
  });

  it('does not auto-send Meet Orion when persisted state is already done', async () => {
    const onDone = vi.fn();
    vi.mocked(readOnboardingState).mockResolvedValue(
      stateWith({
        completed_steps: ['done'],
        completed_at: '2026-07-07T00:00:00.000Z',
      }),
    );

    render(<OnboardingWizard onDone={onDone} />);

    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(mocks.createSession).not.toHaveBeenCalled();
    expect(mocks.setPending).not.toHaveBeenCalled();
  });

  it('restores skipped preview themes through the persisted theme store on unmount', async () => {
    const { unmount } = render(<OnboardingWizard onDone={vi.fn()} />);

    expect(await screen.findByTestId('step-name')).toBeInTheDocument();
    expect(mocks.applyThemeToDocument).toHaveBeenCalledWith('obsidian', false);

    unmount();

    expect(mocks.setTheme).toHaveBeenCalledWith('parchment');
  });
});
