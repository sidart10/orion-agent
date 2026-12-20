import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import OnboardingGate from '@/components/onboarding/OnboardingGate';
import { defaultOnboardingState } from '@/lib/onboarding/state-schema';
import {
  migrateOnboardingStateIfNeeded,
  readOnboardingState,
} from '@/lib/onboarding/state-api';

interface MockOnboardingState {
  isSeeded: boolean;
  isSkipped: boolean;
  isComplete: boolean;
  welcomeShown: boolean;
  hydrate: ReturnType<typeof vi.fn>;
  markWelcomeShown: ReturnType<typeof vi.fn>;
  completeOnboarding: ReturnType<typeof vi.fn>;
  skipTour: ReturnType<typeof vi.fn>;
}

let mockState: MockOnboardingState;
const wizardDone = vi.fn();

function createMockState(overrides: Partial<MockOnboardingState> = {}): MockOnboardingState {
  return {
    isSeeded: false,
    isSkipped: false,
    isComplete: false,
    welcomeShown: false,
    hydrate: vi.fn().mockResolvedValue(undefined),
    markWelcomeShown: vi.fn(),
    completeOnboarding: vi.fn(),
    skipTour: vi.fn(),
    ...overrides,
  };
}

vi.mock('@/stores/onboardingTourStore', () => ({
  useOnboardingTourStore: Object.assign(vi.fn(), {
    getState: vi.fn(() => mockState),
  }),
}));

vi.mock('@/lib/onboarding/state-api', () => ({
  migrateOnboardingStateIfNeeded: vi.fn(),
  readOnboardingState: vi.fn(),
}));

vi.mock('@/components/onboarding/wizard/OnboardingWizard', () => ({
  OnboardingWizard: ({ onDone }: { onDone: () => void }) => {
    wizardDone.mockImplementation(onDone);
    return <button data-testid="onboarding-wizard" onClick={onDone}>wizard</button>;
  },
}));

describe('OnboardingGate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(migrateOnboardingStateIfNeeded).mockResolvedValue(undefined);
    vi.mocked(readOnboardingState).mockResolvedValue(defaultOnboardingState());
  });

  it.each([
    ['not seeded', { isSeeded: false }],
    ['complete', { isSeeded: true, isComplete: true }],
    ['skipped', { isSeeded: true, isSkipped: true }],
    ['welcome shown', { isSeeded: true, welcomeShown: true }],
  ])('renders children when %s', async (_label, overrides) => {
    mockState = createMockState(overrides);
    render(
      <OnboardingGate>
        <div data-testid="app-content">App Content</div>
      </OnboardingGate>,
    );

    expect(await screen.findByTestId('app-content')).toBeInTheDocument();
    expect(screen.queryByTestId('onboarding-wizard')).not.toBeInTheDocument();
  });

  it('mounts the v4 wizard for a seeded fresh user', async () => {
    mockState = createMockState({ isSeeded: true });
    render(
      <OnboardingGate>
        <div data-testid="app-content">App Content</div>
      </OnboardingGate>,
    );

    expect(await screen.findByTestId('onboarding-wizard')).toBeInTheDocument();
    expect(screen.queryByTestId('app-content')).not.toBeInTheDocument();
  });

  it('resumes canonical onboarding progress even when legacy tour says welcome was shown', async () => {
    mockState = createMockState({ isSeeded: true, welcomeShown: true });
    vi.mocked(readOnboardingState).mockResolvedValue({
      ...defaultOnboardingState(),
      completed_steps: ['sign_in', 'name'],
    });

    render(
      <OnboardingGate>
        <div data-testid="app-content">App Content</div>
      </OnboardingGate>,
    );

    expect(await screen.findByTestId('onboarding-wizard')).toBeInTheDocument();
    expect(screen.queryByTestId('app-content')).not.toBeInTheDocument();
  });

  it('skips the wizard from canonical completion and mirrors the legacy tour store', async () => {
    mockState = createMockState({ isSeeded: true });
    vi.mocked(readOnboardingState).mockResolvedValue({
      ...defaultOnboardingState(),
      completed_steps: ['done'],
      completed_at: '2026-07-07T00:00:00.000Z',
    });

    render(
      <OnboardingGate>
        <div data-testid="app-content">App Content</div>
      </OnboardingGate>,
    );

    expect(await screen.findByTestId('app-content')).toBeInTheDocument();
    expect(screen.queryByTestId('onboarding-wizard')).not.toBeInTheDocument();
    expect(mockState.markWelcomeShown).toHaveBeenCalled();
    expect(mockState.completeOnboarding).toHaveBeenCalled();
  });

  it('reveals app content when the wizard completes', async () => {
    mockState = createMockState({ isSeeded: true });
    render(
      <OnboardingGate>
        <div data-testid="app-content">App Content</div>
      </OnboardingGate>,
    );

    fireEvent.click(await screen.findByTestId('onboarding-wizard'));
    expect(await screen.findByTestId('app-content')).toBeInTheDocument();
  });
});
