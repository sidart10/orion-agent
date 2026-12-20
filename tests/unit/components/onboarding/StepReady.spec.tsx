import { type ButtonHTMLAttributes, type ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { StepReady } from '@/components/onboarding/wizard/StepReady';
import { defaultOnboardingState } from '@/lib/onboarding/state-schema';
import { credentialsListStatus, type ProviderStatusView } from '@/lib/ipc/credentials';
import { setPreference } from '@/lib/ipc/preferences';
import { anthropicOAuthStatus } from '@/lib/ipc/anthropic-oauth';
import { codexOAuthStatus } from '@/lib/ipc/codex-oauth';

const stores = vi.hoisted(() => ({
  user: { email: 'sid@example.com' } as { email: string } | null,
  vaultRoot: '/Users/example/Orion' as string | undefined,
  activeTheme: 'obsidian',
}));

vi.mock('@/components/ui', () => ({
  Button: ({
    children,
    variant: _variant,
    size: _size,
    ...props
  }: ButtonHTMLAttributes<HTMLButtonElement> & { children: ReactNode; variant?: string; size?: string }) => (
    <button {...props}>{children}</button>
  ),
}));

vi.mock('@/components/ui/toggle-switch', () => ({
  ToggleSwitch: ({
    checked,
    onChange,
    label,
  }: {
    checked: boolean;
    onChange: (checked: boolean) => void;
    label: string;
  }) => (
    <input
      type="checkbox"
      role="switch"
      aria-label={label}
      checked={checked}
      onChange={() => onChange(!checked)}
    />
  ),
}));

vi.mock('sonner', () => ({ toast: { info: vi.fn() } }));

vi.mock('@/lib/ipc/preferences', () => ({
  PREFERENCE_KEYS: { NOTIFICATIONS_ENABLED: 'notifications_enabled' },
  setPreference: vi.fn(),
}));

vi.mock('@/lib/ipc/credentials', () => ({
  credentialsListStatus: vi.fn(),
}));

vi.mock('@/lib/ipc/anthropic-oauth', () => ({
  anthropicOAuthStatus: vi.fn(),
}));

vi.mock('@/lib/ipc/codex-oauth', () => ({
  codexOAuthStatus: vi.fn(),
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: (selector: (s: { user: typeof stores.user }) => unknown) => selector({ user: stores.user }),
}));

vi.mock('@/stores/vaultStore', () => ({
  useVaultStore: (selector: (s: { paths: { vaultRoot: string | undefined } }) => unknown) =>
    selector({ paths: { vaultRoot: stores.vaultRoot } }),
}));

vi.mock('@/stores/themeStore', () => ({
  useThemeStore: (selector: (s: { activeTheme: string }) => unknown) => selector({ activeTheme: stores.activeTheme }),
}));

const byokStatus = (provider: string): ProviderStatusView =>
  ({ provider, configured: true, credentialSource: 'byok' }) as unknown as ProviderStatusView;

describe('StepReady', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(credentialsListStatus).mockResolvedValue([]);
    vi.mocked(anthropicOAuthStatus).mockResolvedValue({ connected: false });
    vi.mocked(codexOAuthStatus).mockResolvedValue({ connected: false });
    vi.mocked(setPreference).mockResolvedValue(undefined);
  });

  it('summarizes real reads: email, vault, theme, and the Orion Credits default', async () => {
    render(<StepReady state={defaultOnboardingState()} onAdvance={vi.fn()} />);

    await waitFor(() => expect(credentialsListStatus).toHaveBeenCalled());
    expect(screen.getByText('sid@example.com')).toBeInTheDocument();
    expect(screen.getByText('/Users/example/Orion')).toBeInTheDocument();
    expect(screen.getByText('obsidian')).toBeInTheDocument();
    expect(screen.getByText('Orion Credits')).toBeInTheDocument();
  });

  it('labels billing "Connected subscription" when an OAuth status reports connected', async () => {
    vi.mocked(codexOAuthStatus).mockResolvedValue({ connected: true });

    render(<StepReady state={defaultOnboardingState()} onAdvance={vi.fn()} />);

    await waitFor(() => expect(screen.getByText('Connected subscription')).toBeInTheDocument());
  });

  it('labels billing "Using your own key" for a verified BYOK provider', async () => {
    vi.mocked(credentialsListStatus).mockResolvedValue([byokStatus('anthropic')]);

    render(<StepReady state={defaultOnboardingState()} onAdvance={vi.fn()} />);

    await waitFor(() => expect(screen.getByText('Using your own key')).toBeInTheDocument());
  });

  it('labels billing "Deciding later" for a byok choice with nothing connected', async () => {
    render(
      <StepReady state={{ ...defaultOnboardingState(), ai_choice: 'byok' }} onAdvance={vi.fn()} />,
    );

    await waitFor(() => expect(credentialsListStatus).toHaveBeenCalled());
    expect(screen.getByText('Deciding later')).toBeInTheDocument();
  });

  it('persists the notifications toggle through the preference key', async () => {
    render(<StepReady state={defaultOnboardingState()} onAdvance={vi.fn()} />);

    fireEvent.click(screen.getByRole('switch', { name: 'In-app notes' }));

    await waitFor(() => expect(setPreference).toHaveBeenCalledWith('notifications_enabled', 'false'));
  });

  it('fires an in-app test toast from "Send a test"', () => {
    render(<StepReady state={defaultOnboardingState()} onAdvance={vi.fn()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Send a test' }));

    expect(toast.info).toHaveBeenCalledTimes(1);
  });

  it('Meet Orion advances with the notifications choice', async () => {
    const onAdvance = vi.fn().mockResolvedValue(undefined);
    render(<StepReady state={defaultOnboardingState()} onAdvance={onAdvance} />);

    fireEvent.click(screen.getByRole('button', { name: 'Meet Orion' }));

    await waitFor(() => expect(onAdvance).toHaveBeenCalledWith({ notifications_enabled: true }));
  });
});
