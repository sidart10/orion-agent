import { type ButtonHTMLAttributes, type ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StepConnectVerify } from '@/components/onboarding/wizard/StepConnectVerify';
import {
  credentialsDelete,
  credentialsListStatus,
} from '@/lib/ipc/credentials';
import { anthropicOAuthDisconnect, anthropicOAuthStatus } from '@/lib/ipc/anthropic-oauth';
import { codexOAuthDisconnect, codexOAuthStatus } from '@/lib/ipc/codex-oauth';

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

vi.mock('@/components/ui/dialog', () => ({
  Dialog: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogDescription: ({ children }: { children: ReactNode }) => <p>{children}</p>,
  DialogFooter: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogHeader: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  DialogTitle: ({ children }: { children: ReactNode }) => <h2>{children}</h2>,
}));

vi.mock('@/lib/ipc/credentials', () => ({
  credentialsDelete: vi.fn(),
  credentialsListStatus: vi.fn(),
  credentialsSet: vi.fn(),
  credentialsVerify: vi.fn(),
  subscribeToCredentialRestartEvents: vi.fn().mockResolvedValue(vi.fn()),
}));

vi.mock('@/lib/ipc/anthropic-oauth', () => ({
  anthropicOAuthCancel: vi.fn(),
  anthropicOAuthDisconnect: vi.fn(),
  anthropicOAuthLogin: vi.fn(),
  anthropicOAuthStatus: vi.fn(),
  subscribeAnthropicOAuthEvents: vi.fn().mockResolvedValue(vi.fn()),
}));

vi.mock('@/lib/ipc/codex-oauth', () => ({
  codexOAuthCancel: vi.fn(),
  codexOAuthDisconnect: vi.fn(),
  codexOAuthLogin: vi.fn(),
  codexOAuthStatus: vi.fn(),
  subscribeCodexOAuthEvents: vi.fn().mockResolvedValue(vi.fn()),
}));

vi.mock('@/lib/logger', () => ({
  logger: {
    warn: vi.fn(),
  },
}));

describe('StepConnectVerify', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(credentialsListStatus).mockResolvedValue([
      {
        provider: 'anthropic',
        configured: true,
        maskedPreview: '…ant',
        credentialSource: 'byok',
      },
      {
        provider: 'openai',
        configured: true,
        maskedPreview: '…oai',
        credentialSource: 'byok',
      },
    ]);
    vi.mocked(credentialsDelete).mockResolvedValue(undefined);
    vi.mocked(anthropicOAuthStatus).mockResolvedValue({ connected: true });
    vi.mocked(codexOAuthStatus).mockResolvedValue({ connected: true });
    vi.mocked(anthropicOAuthDisconnect).mockResolvedValue(undefined);
    vi.mocked(codexOAuthDisconnect).mockResolvedValue(undefined);
  });

  it('switches real provider routing back to Orion Credits before advancing', async () => {
    const onAdvance = vi.fn().mockResolvedValue(undefined);

    render(<StepConnectVerify state={{} as never} onAdvance={onAdvance} />);

    fireEvent.click(screen.getByRole('button', { name: 'Use credits instead' }));

    await waitFor(() => expect(credentialsDelete).toHaveBeenCalledWith('anthropic'));
    expect(credentialsDelete).toHaveBeenCalledWith('openai');
    expect(anthropicOAuthDisconnect).toHaveBeenCalled();
    expect(codexOAuthDisconnect).toHaveBeenCalled();
    expect(onAdvance).toHaveBeenCalledWith({ ai_choice: 'credits' });
  });

  it('does not advance to Credits when provider reset fails', async () => {
    vi.mocked(codexOAuthDisconnect).mockRejectedValueOnce(new Error('disconnect failed'));
    const onAdvance = vi.fn().mockResolvedValue(undefined);

    render(<StepConnectVerify state={{} as never} onAdvance={onAdvance} />);

    fireEvent.click(screen.getByRole('button', { name: 'Use credits instead' }));

    expect(await screen.findByText(/Couldn't switch to Orion Credits/)).toBeInTheDocument();
    expect(onAdvance).not.toHaveBeenCalled();
  });
});
