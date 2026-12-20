import { type ButtonHTMLAttributes, type ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StepAiAccounts } from '@/components/onboarding/wizard/StepAiAccounts';
import { defaultOnboardingState } from '@/lib/onboarding/state-schema';
import { credentialsListStatus } from '@/lib/ipc/credentials';
import { anthropicOAuthStatus } from '@/lib/ipc/anthropic-oauth';
import { codexOAuthStatus } from '@/lib/ipc/codex-oauth';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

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

vi.mock('@/lib/ipc/credentials', () => ({
  credentialsListStatus: vi.fn(),
}));

vi.mock('@/lib/ipc/anthropic-oauth', () => ({
  anthropicOAuthStatus: vi.fn(),
}));

vi.mock('@/lib/ipc/codex-oauth', () => ({
  codexOAuthStatus: vi.fn(),
}));

describe('StepAiAccounts', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(credentialsListStatus).mockResolvedValue([]);
    vi.mocked(anthropicOAuthStatus).mockResolvedValue({ connected: false });
    vi.mocked(codexOAuthStatus).mockResolvedValue({ connected: false });
  });

  it('preselects existing accounts without auto-advancing', async () => {
    vi.mocked(anthropicOAuthStatus).mockResolvedValue({ connected: true });
    const onAdvance = vi.fn().mockResolvedValue(undefined);

    render(<StepAiAccounts state={defaultOnboardingState()} onAdvance={onAdvance} />);

    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
    await waitFor(() => expect(anthropicOAuthStatus).toHaveBeenCalled());
    expect(onAdvance).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

    await waitFor(() => expect(onAdvance).toHaveBeenCalledWith({ ai_choice: 'byok' }));
  });

  it('does not submit the default credits choice before account detection settles', async () => {
    const probe = deferred<{ connected: boolean }>();
    vi.mocked(anthropicOAuthStatus).mockReturnValue(probe.promise);
    const onAdvance = vi.fn().mockResolvedValue(undefined);

    render(<StepAiAccounts state={defaultOnboardingState()} onAdvance={onAdvance} />);

    const continueButton = screen.getByRole('button', { name: 'Continue' });
    expect(continueButton).toBeDisabled();
    fireEvent.click(continueButton);
    expect(onAdvance).not.toHaveBeenCalled();

    probe.resolve({ connected: true });

    await waitFor(() => expect(continueButton).not.toBeDisabled());
    fireEvent.click(continueButton);

    await waitFor(() => expect(onAdvance).toHaveBeenCalledWith({ ai_choice: 'byok' }));
  });

  it('keeps an explicit credits choice when accounts already exist', async () => {
    vi.mocked(anthropicOAuthStatus).mockResolvedValue({ connected: true });
    const onAdvance = vi.fn().mockResolvedValue(undefined);

    render(
      <StepAiAccounts
        state={{ ...defaultOnboardingState(), ai_choice: 'credits' }}
        onAdvance={onAdvance}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));

    await waitFor(() => expect(onAdvance).toHaveBeenCalledWith({ ai_choice: 'credits' }));
  });
});
