/**
 * Tests for AiAccountsSection — BYOK "AI Accounts" settings tab
 * (VAL-021 + VAL-022 + VAL-023 + VAL-024)
 *
 * VAL-021: editorial provider rows render for the runtime-capable provider set,
 * status pills reflect configured/credential-source, "More providers" expands.
 * VAL-022: expanding a row shows the inline key form; an `sk-ant-oat01-` value
 * in the Anthropic field shows the reject message and blocks Save; verify→save
 * calls the right IPC wrappers.
 * VAL-023: OpenRouter has an OAuth sign-in entry mode alongside paste-a-key.
 * VAL-024: every credential-source switch (Save → BYOK, Remove → Orion Credits,
 * OAuth sign-in → BYOK) is gated behind a confirm dialog explaining the cost
 * shift; cancel aborts the switch, confirm commits it.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// =============================================================================
// Mocks
// =============================================================================

vi.mock('@/lib/ipc/credentials', () => ({
  credentialsListStatus: vi.fn(),
  credentialsSet: vi.fn(),
  credentialsDelete: vi.fn(),
  credentialsVerify: vi.fn(),
  credentialsOpenrouterOauth: vi.fn(),
  credentialsGetAuditLog: vi.fn(),
}));

vi.mock('@/lib/ipc/codex-oauth', () => ({
  codexOAuthLogin: vi.fn(),
  codexOAuthCancel: vi.fn(),
  codexOAuthDisconnect: vi.fn(),
  codexOAuthStatus: vi.fn(async () => ({ connected: false })),
  subscribeCodexOAuthEvents: vi.fn(async () => vi.fn()),
}));

vi.mock('@/lib/ipc/anthropic-oauth', () => ({
  anthropicOAuthLogin: vi.fn(),
  anthropicOAuthCancel: vi.fn(),
  anthropicOAuthDisconnect: vi.fn(),
  anthropicOAuthStatus: vi.fn(async () => ({ connected: false })),
  subscribeAnthropicOAuthEvents: vi.fn(async () => vi.fn()),
}));

// The cost + activity sections (VAL-030/032) read these IPC surfaces.
vi.mock('@/lib/ipc/preferences', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ipc/preferences')>();
  return { ...actual, getPreference: vi.fn() };
});

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('@tauri-apps/plugin-opener', () => ({
  openUrl: vi.fn(),
}));

import {
  credentialsListStatus,
  credentialsSet,
  credentialsVerify,
  credentialsDelete,
  credentialsOpenrouterOauth,
  credentialsGetAuditLog,
  type ProviderStatusView,
} from '@/lib/ipc/credentials';
import { getPreference } from '@/lib/ipc/preferences';
import { codexOAuthStatus } from '@/lib/ipc/codex-oauth';
import {
  AiAccountsSection,
  deriveRowStatus,
  MAIN_PROVIDERS,
  MORE_PROVIDERS,
  ANTHROPIC_OAUTH_REJECT_MESSAGE,
} from '@/components/settings/AiAccountsSection';

const mockList = vi.mocked(credentialsListStatus);
const mockSet = vi.mocked(credentialsSet);
const mockVerify = vi.mocked(credentialsVerify);
const mockDelete = vi.mocked(credentialsDelete);
const mockOauth = vi.mocked(credentialsOpenrouterOauth);
const mockAuditLog = vi.mocked(credentialsGetAuditLog);
const mockGetPref = vi.mocked(getPreference);
const mockCodexStatus = vi.mocked(codexOAuthStatus);

function makeStatus(over: Partial<ProviderStatusView>): ProviderStatusView {
  return {
    provider: 'anthropic',
    configured: false,
    maskedPreview: null,
    credentialSource: 'orionCredits',
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockList.mockResolvedValue([]);
  // VAL-030/032 sections mount inside AiAccountsSection — give them inert
  // defaults so the existing VAL-021..024 tests are unaffected.
  mockAuditLog.mockResolvedValue([]);
  mockGetPref.mockResolvedValue(null);
});

// =============================================================================
// VAL-021 — rows + status pills
// =============================================================================

describe('AiAccountsSection — provider set (VAL-021)', () => {
  it('renders a row for each runtime-capable main provider', async () => {
    render(<AiAccountsSection />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());

    for (const p of MAIN_PROVIDERS) {
      expect(screen.getByTestId(`ai-account-row-${p.slug}`)).toBeInTheDocument();
    }
  });

  it('never lists dropped providers (together/fireworks/cohere/perplexity)', () => {
    // These four were removed from KNOWN_PROVIDERS entirely — they have no Pi
    // runtime path, so a stored key would be inert. The card set must never
    // surface them.
    const slugs = [...MAIN_PROVIDERS, ...MORE_PROVIDERS].map((p) => p.slug);
    for (const dropped of ['together', 'fireworks', 'cohere', 'perplexity']) {
      expect(slugs).not.toContain(dropped);
    }
  });

  it("reveals the secondary providers when 'More providers' is expanded", async () => {
    const user = userEvent.setup();
    render(<AiAccountsSection />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());

    // Secondary rows hidden until expanded.
    expect(screen.queryByTestId('ai-account-row-mistral')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('ai-account-more-providers'));

    for (const p of MORE_PROVIDERS) {
      expect(screen.getByTestId(`ai-account-row-${p.slug}`)).toBeInTheDocument();
    }
  });

  it("shows the masked preview + 'Your key' pill for a BYOK-configured provider", async () => {
    mockList.mockResolvedValue([
      makeStatus({
        provider: 'openai',
        configured: true,
        maskedPreview: '…aB3x',
        credentialSource: 'byok',
      }),
    ]);
    render(<AiAccountsSection />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());

    const row = screen.getByTestId('ai-account-row-openai');
    expect(within(row).getByText('Your key')).toBeInTheDocument();
    expect(within(row).getByText('…aB3x')).toBeInTheDocument();
  });

  it('does not offer a Google row (UI-offering removal 2026-07-06; Rust backend dormant)', async () => {
    const user = userEvent.setup();
    render(<AiAccountsSection />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());

    await user.click(screen.getByTestId('ai-account-more-providers'));

    expect([...MAIN_PROVIDERS, ...MORE_PROVIDERS].map((p) => p.slug)).not.toContain('google');
    expect(screen.queryByTestId('ai-account-row-google')).not.toBeInTheDocument();
  });
});

describe('AiAccountsSection — ChatGPT subscription wallet', () => {
  it('treats ChatGPT Pro as a full Codex wallet, not a limited tier', async () => {
    mockCodexStatus.mockResolvedValue({
      connected: true,
      planType: 'pro',
      source: 'codex-cli',
    });

    render(<AiAccountsSection />);

    expect(await screen.findByTestId('codex-wallet')).toHaveTextContent('Pro · via Codex CLI');
    expect(screen.queryByTestId('codex-limited-hint')).not.toBeInTheDocument();
  });

  it('keeps the limited-tier hint for known limited Codex plans', async () => {
    mockCodexStatus.mockResolvedValue({
      connected: true,
      planType: 'prolite',
      source: 'codex-cli',
    });

    render(<AiAccountsSection />);

    expect(await screen.findByTestId('codex-wallet')).toHaveTextContent('Prolite · via Codex CLI');
    expect(screen.getByTestId('codex-limited-hint')).toHaveTextContent('Limited tier');
  });
});

describe('deriveRowStatus — credential-source mapping (VAL-021)', () => {
  it("maps undefined status to 'Not connected'", () => {
    expect(deriveRowStatus(undefined)).toEqual({
      key: 'unconfigured',
      label: 'Not connected',
      detail: null,
    });
  });

  it("maps configured + orionCredits to 'Orion Credits'", () => {
    expect(
      deriveRowStatus(makeStatus({ configured: true, credentialSource: 'orionCredits' })),
    ).toMatchObject({ key: 'configured', label: 'Orion Credits' });
  });

  it("maps configured + byok to 'Your key' with masked preview", () => {
    expect(
      deriveRowStatus(
        makeStatus({
          configured: true,
          credentialSource: 'byok',
          maskedPreview: '…aB3x',
        }),
      ),
    ).toEqual({ key: 'configured', label: 'Your key', detail: '…aB3x' });
  });

  it("maps byok-without-key to the explicit 'Invalid' error state", () => {
    expect(
      deriveRowStatus(makeStatus({ configured: false, credentialSource: 'byok' })),
    ).toMatchObject({ key: 'invalid', label: 'Invalid' });
  });

  it("maps a local provider to the 'Local' pill regardless of status", () => {
    expect(deriveRowStatus(undefined, true)).toEqual({
      key: 'local',
      label: 'Local',
      detail: null,
    });
    // Even a (nonsensical) stored status never demotes a local provider.
    expect(
      deriveRowStatus(makeStatus({ configured: false, credentialSource: 'orionCredits' }), true),
    ).toMatchObject({ key: 'local', label: 'Local' });
  });
});

// =============================================================================
// VAL-022 — inline key form
// =============================================================================

describe('AiAccountsSection — inline key form (VAL-022)', () => {
  it('expands a row to reveal the key form', async () => {
    const user = userEvent.setup();
    render(<AiAccountsSection />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());

    expect(screen.queryByLabelText('OpenAI API key')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('ai-account-row-openai'));

    expect(screen.getByLabelText('OpenAI API key')).toBeInTheDocument();
  });

  it('rejects an sk-ant-oat01- value in the Anthropic field and blocks Save', async () => {
    const user = userEvent.setup();
    render(<AiAccountsSection />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());

    await user.click(screen.getByTestId('ai-account-row-anthropic'));
    const input = screen.getByLabelText('Anthropic API key');
    await user.type(input, 'sk-ant-oat01-abc123');

    expect(screen.getByText(ANTHROPIC_OAUTH_REJECT_MESSAGE)).toBeInTheDocument();

    // Verify must not run, Save stays disabled.
    expect(screen.getByRole('button', { name: 'Verify' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(mockVerify).not.toHaveBeenCalled();
  });

  it('verify→save calls credentialsVerify then credentialsSet', async () => {
    const user = userEvent.setup();
    mockVerify.mockResolvedValue({ valid: true, detail: 'verified' });
    mockSet.mockResolvedValue();
    render(<AiAccountsSection />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());

    await user.click(screen.getByTestId('ai-account-row-openai'));
    await user.type(screen.getByLabelText('OpenAI API key'), 'sk-real-key');

    await user.click(screen.getByRole('button', { name: 'Verify' }));
    await waitFor(() => expect(mockVerify).toHaveBeenCalledWith('openai', 'sk-real-key'));

    const saveBtn = screen.getByRole('button', { name: 'Save' });
    await waitFor(() => expect(saveBtn).toBeEnabled());
    await user.click(saveBtn);

    // VAL-024: Save now opens a confirm dialog — accept it to commit.
    await user.click(screen.getByTestId('source-switch-confirm'));

    await waitFor(() => expect(mockSet).toHaveBeenCalledWith('openai', 'sk-real-key'));
    // Refresh after a successful save.
    await waitFor(() => expect(mockList).toHaveBeenCalledTimes(2));
  });

  it('does not call credentialsSet when verify rejects the key', async () => {
    const user = userEvent.setup();
    mockVerify.mockResolvedValue({
      valid: false,
      detail: 'invalid key (HTTP 401)',
    });
    render(<AiAccountsSection />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());

    await user.click(screen.getByTestId('ai-account-row-openai'));
    await user.type(screen.getByLabelText('OpenAI API key'), 'bad-key');
    await user.click(screen.getByRole('button', { name: 'Verify' }));

    await waitFor(() => expect(screen.getByText('invalid key (HTTP 401)')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    expect(mockSet).not.toHaveBeenCalled();
  });

  it('shows a remove-key affordance for a configured provider', async () => {
    const user = userEvent.setup();
    mockDelete.mockResolvedValue();
    mockList.mockResolvedValue([
      makeStatus({
        provider: 'openai',
        configured: true,
        maskedPreview: '…aB3x',
        credentialSource: 'byok',
      }),
    ]);
    render(<AiAccountsSection />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());

    await user.click(screen.getByTestId('ai-account-row-openai'));
    const removeBtn = screen.getByRole('button', { name: 'Remove key' });
    await user.click(removeBtn);

    // VAL-024: Remove now opens a confirm dialog — accept it to commit.
    await user.click(screen.getByTestId('source-switch-confirm'));

    await waitFor(() => expect(mockDelete).toHaveBeenCalledWith('openai'));
  });

  it('renders a local-provider notice for Ollama instead of a key form', async () => {
    const user = userEvent.setup();
    render(<AiAccountsSection />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());

    await user.click(screen.getByTestId('ai-account-more-providers'));
    await user.click(screen.getByTestId('ai-account-row-ollama'));

    expect(screen.getByText(/Local — no key needed/i)).toBeInTheDocument();
    expect(screen.queryByLabelText('Ollama API key')).not.toBeInTheDocument();
  });
});

// =============================================================================
// VAL-023 — OpenRouter PKCE OAuth sign-in
// =============================================================================

describe('AiAccountsSection — OpenRouter OAuth sign-in (VAL-023)', () => {
  it("shows a 'Sign in via OpenRouter' button alongside the paste-key input", async () => {
    const user = userEvent.setup();
    render(<AiAccountsSection />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());

    await user.click(screen.getByTestId('ai-account-more-providers'));
    await user.click(screen.getByTestId('ai-account-row-openrouter'));

    // Both entry modes are present in the expanded OpenRouter form.
    expect(screen.getByRole('button', { name: 'Sign in via OpenRouter' })).toBeInTheDocument();
    expect(screen.getByLabelText('OpenRouter API key')).toBeInTheDocument();
  });

  it('does NOT show an OAuth button for a non-OAuth provider (OpenAI)', async () => {
    const user = userEvent.setup();
    render(<AiAccountsSection />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());

    await user.click(screen.getByTestId('ai-account-row-openai'));

    expect(screen.queryByRole('button', { name: /Sign in via/i })).not.toBeInTheDocument();
  });

  it("clicking 'Sign in via OpenRouter' calls credentialsOpenrouterOauth and refreshes on success", async () => {
    const user = userEvent.setup();
    mockOauth.mockResolvedValue({ success: true, maskedPreview: '…r1x9' });
    render(<AiAccountsSection />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());

    await user.click(screen.getByTestId('ai-account-more-providers'));
    await user.click(screen.getByTestId('ai-account-row-openrouter'));

    await user.click(screen.getByRole('button', { name: 'Sign in via OpenRouter' }));

    // VAL-024: OAuth is a Credits → BYOK switch — accept the pre-flight confirm.
    await user.click(screen.getByTestId('source-switch-confirm'));

    await waitFor(() => expect(mockOauth).toHaveBeenCalledTimes(1));
    // A successful sign-in refreshes the row list (2nd credentialsListStatus).
    await waitFor(() => expect(mockList).toHaveBeenCalledTimes(2));
  });

  it('surfaces an error when the OAuth flow rejects', async () => {
    const user = userEvent.setup();
    mockOauth.mockRejectedValue(new Error('timed out'));
    render(<AiAccountsSection />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());

    await user.click(screen.getByTestId('ai-account-more-providers'));
    await user.click(screen.getByTestId('ai-account-row-openrouter'));

    await user.click(screen.getByRole('button', { name: 'Sign in via OpenRouter' }));
    // VAL-024: accept the pre-flight confirm so the OAuth flow runs (+ fails).
    await user.click(screen.getByTestId('source-switch-confirm'));

    await waitFor(() => expect(screen.getByText(/Sign-in didn't complete/i)).toBeInTheDocument());
  });
});

// =============================================================================
// VAL-024 — credential-source switch confirm dialog
// =============================================================================

describe('AiAccountsSection — source-switch confirm dialog (VAL-024)', () => {
  it('shows a cost-shift confirm dialog before Save commits (Orion Credits → BYOK)', async () => {
    const user = userEvent.setup();
    mockVerify.mockResolvedValue({ valid: true, detail: 'verified' });
    mockSet.mockResolvedValue();
    render(<AiAccountsSection />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());

    await user.click(screen.getByTestId('ai-account-row-openai'));
    await user.type(screen.getByLabelText('OpenAI API key'), 'sk-real-key');
    await user.click(screen.getByRole('button', { name: 'Verify' }));

    const saveBtn = screen.getByRole('button', { name: 'Save' });
    await waitFor(() => expect(saveBtn).toBeEnabled());
    await user.click(saveBtn);

    // The confirm dialog appears and names the cost shift — Save has NOT committed.
    expect(screen.getByTestId('source-switch-confirm-dialog')).toBeInTheDocument();
    expect(screen.getByText(/Switch OpenAI to your own key\?/i)).toBeInTheDocument();
    expect(screen.getByText(/bill your own OpenAI account directly/i)).toBeInTheDocument();
    expect(mockSet).not.toHaveBeenCalled();
  });

  it('commits the Save only after the user confirms the switch', async () => {
    const user = userEvent.setup();
    mockVerify.mockResolvedValue({ valid: true, detail: 'verified' });
    mockSet.mockResolvedValue();
    render(<AiAccountsSection />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());

    await user.click(screen.getByTestId('ai-account-row-openai'));
    await user.type(screen.getByLabelText('OpenAI API key'), 'sk-real-key');
    await user.click(screen.getByRole('button', { name: 'Verify' }));
    const saveBtn = screen.getByRole('button', { name: 'Save' });
    await waitFor(() => expect(saveBtn).toBeEnabled());
    await user.click(saveBtn);

    await user.click(screen.getByTestId('source-switch-confirm'));

    await waitFor(() => expect(mockSet).toHaveBeenCalledWith('openai', 'sk-real-key'));
  });

  it('aborts the Save when the user cancels the confirm dialog', async () => {
    const user = userEvent.setup();
    mockVerify.mockResolvedValue({ valid: true, detail: 'verified' });
    mockSet.mockResolvedValue();
    render(<AiAccountsSection />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());

    await user.click(screen.getByTestId('ai-account-row-openai'));
    await user.type(screen.getByLabelText('OpenAI API key'), 'sk-real-key');
    await user.click(screen.getByRole('button', { name: 'Verify' }));
    const saveBtn = screen.getByRole('button', { name: 'Save' });
    await waitFor(() => expect(saveBtn).toBeEnabled());
    await user.click(saveBtn);

    await user.click(screen.getByTestId('source-switch-cancel'));

    // Dialog dismissed, no credential write.
    await waitFor(() =>
      expect(screen.queryByTestId('source-switch-confirm-dialog')).not.toBeInTheDocument(),
    );
    expect(mockSet).not.toHaveBeenCalled();
  });

  it('shows a return-to-credits confirm dialog before Remove commits (BYOK → Orion Credits)', async () => {
    const user = userEvent.setup();
    mockDelete.mockResolvedValue();
    mockList.mockResolvedValue([
      makeStatus({
        provider: 'openai',
        configured: true,
        maskedPreview: '…aB3x',
        credentialSource: 'byok',
      }),
    ]);
    render(<AiAccountsSection />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());

    await user.click(screen.getByTestId('ai-account-row-openai'));
    await user.click(screen.getByRole('button', { name: 'Remove key' }));

    // The confirm dialog appears and names the billing return — no delete yet.
    expect(screen.getByText(/Return OpenAI to Orion Credits\?/i)).toBeInTheDocument();
    expect(screen.getByText(/will bill Orion Credits again/i)).toBeInTheDocument();
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it('aborts the Remove when the user cancels the confirm dialog', async () => {
    const user = userEvent.setup();
    mockDelete.mockResolvedValue();
    mockList.mockResolvedValue([
      makeStatus({
        provider: 'openai',
        configured: true,
        maskedPreview: '…aB3x',
        credentialSource: 'byok',
      }),
    ]);
    render(<AiAccountsSection />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());

    await user.click(screen.getByTestId('ai-account-row-openai'));
    await user.click(screen.getByRole('button', { name: 'Remove key' }));
    await user.click(screen.getByTestId('source-switch-cancel'));

    await waitFor(() =>
      expect(screen.queryByTestId('source-switch-confirm-dialog')).not.toBeInTheDocument(),
    );
    expect(mockDelete).not.toHaveBeenCalled();
  });

  it('pre-flight confirms the cost shift before launching the OpenRouter OAuth flow', async () => {
    const user = userEvent.setup();
    mockOauth.mockResolvedValue({ success: true, maskedPreview: '…r1x9' });
    render(<AiAccountsSection />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());

    await user.click(screen.getByTestId('ai-account-more-providers'));
    await user.click(screen.getByTestId('ai-account-row-openrouter'));
    await user.click(screen.getByRole('button', { name: 'Sign in via OpenRouter' }));

    // Confirm dialog appears BEFORE the OAuth browser flow runs.
    expect(screen.getByText(/Switch OpenRouter to your own key\?/i)).toBeInTheDocument();
    expect(mockOauth).not.toHaveBeenCalled();

    await user.click(screen.getByTestId('source-switch-confirm'));
    await waitFor(() => expect(mockOauth).toHaveBeenCalledTimes(1));
  });
});

// =============================================================================
// Phase 2 — billing-mode segmented control + Ollama "Local" pill
// =============================================================================

describe('AiAccountsSection — billing-mode segment + Local pill (Phase 2)', () => {
  it("shows the Local pill on the Ollama row (never 'Not connected')", async () => {
    const user = userEvent.setup();
    render(<AiAccountsSection />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());

    await user.click(screen.getByTestId('ai-account-more-providers'));

    const row = screen.getByTestId('ai-account-row-ollama');
    expect(within(row).getByText('Local')).toBeInTheDocument();
    expect(within(row).queryByText('Not connected')).not.toBeInTheDocument();
  });

  it('segment shows Orion credits active for an unconfigured provider', async () => {
    const user = userEvent.setup();
    render(<AiAccountsSection />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());

    await user.click(screen.getByTestId('ai-account-row-openai'));

    expect(screen.getByTestId('billing-mode-credits-openai')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByTestId('billing-mode-byok-openai')).toHaveAttribute('aria-pressed', 'false');
  });

  it("'Use my own key' on a credits provider focuses the key input, mutating nothing", async () => {
    const user = userEvent.setup();
    render(<AiAccountsSection />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());

    await user.click(screen.getByTestId('ai-account-row-openai'));
    await user.click(screen.getByTestId('billing-mode-byok-openai'));

    expect(screen.getByLabelText('OpenAI API key')).toHaveFocus();
    expect(mockSet).not.toHaveBeenCalled();
    expect(mockDelete).not.toHaveBeenCalled();
    // No confirm dialog either — nothing to confirm without a verified key.
    expect(screen.queryByText(/Switch OpenAI to your own key\?/i)).not.toBeInTheDocument();
  });

  it("segment shows 'Use my own key' active for a byok provider", async () => {
    const user = userEvent.setup();
    mockList.mockResolvedValue([
      makeStatus({
        provider: 'openai',
        configured: true,
        credentialSource: 'byok',
        maskedPreview: '…xY9z',
      }),
    ]);
    render(<AiAccountsSection />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());

    await user.click(screen.getByTestId('ai-account-row-openai'));

    expect(screen.getByTestId('billing-mode-byok-openai')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('billing-mode-credits-openai')).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  it("'Orion credits' on a byok provider routes through the VAL-024 remove confirm", async () => {
    const user = userEvent.setup();
    mockList.mockResolvedValue([
      makeStatus({
        provider: 'openai',
        configured: true,
        credentialSource: 'byok',
        maskedPreview: '…xY9z',
      }),
    ]);
    mockDelete.mockResolvedValue(undefined);
    render(<AiAccountsSection />);
    await waitFor(() => expect(mockList).toHaveBeenCalled());

    await user.click(screen.getByTestId('ai-account-row-openai'));
    await user.click(screen.getByTestId('billing-mode-credits-openai'));

    // The switch is parked behind the confirm dialog — no delete yet.
    expect(screen.getByText(/Return OpenAI to Orion Credits\?/i)).toBeInTheDocument();
    expect(mockDelete).not.toHaveBeenCalled();

    await user.click(screen.getByTestId('source-switch-confirm'));
    await waitFor(() => expect(mockDelete).toHaveBeenCalledWith('openai'));
  });
});
