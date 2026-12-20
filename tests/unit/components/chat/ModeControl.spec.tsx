import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ModeControl } from '@/components/chat/ModeControl';
import { useChatSettingsStore } from '@/stores/chatSettingsStore';
import { useUnrestrictedConsentStore } from '@/stores/unrestrictedConsentStore';

const invokeMock = vi.hoisted(() => vi.fn());
const listenMock = vi.hoisted(() => vi.fn(async () => () => {}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));
vi.mock('@tauri-apps/api/event', () => ({ listen: listenMock }));

type ConsentState = {
  consentVersion: number;
  identityAvailable: boolean;
  acknowledged: boolean;
  acknowledgedAt: string | null;
  userIdentity: string | null;
};

/** Route the mocked Tauri invoke by command so rollout + consent coexist. */
function mockRuntime({
  rollout = { enabled: true, forceSandboxed: false, revision: 2 },
  consent = {
    consentVersion: 1,
    identityAvailable: true,
    acknowledged: false,
    acknowledgedAt: null,
    userIdentity: 'uid-1',
  } as ConsentState,
  acknowledgeError = null as string | null,
} = {}) {
  let current = { ...consent };
  invokeMock.mockImplementation(async (command: string) => {
    switch (command) {
      case 'get_access_policy_rollout':
        return rollout;
      case 'get_unrestricted_consent_state':
        return current;
      case 'acknowledge_unrestricted_consent':
        if (acknowledgeError) throw new Error(acknowledgeError);
        current = { ...current, acknowledged: true, acknowledgedAt: '2026-09-08T00:00:00Z' };
        return current;
      default:
        throw new Error(`unexpected invoke: ${command}`);
    }
  });
}

describe('ModeControl', () => {
  beforeEach(() => {
    useChatSettingsStore.getState().reset();
    useUnrestrictedConsentStore.getState().reset();
    invokeMock.mockReset();
    listenMock.mockClear();
    mockRuntime();
  });

  it('renders only Sandboxed and Unrestricted', async () => {
    const user = userEvent.setup();
    render(<ModeControl />);
    await user.click(screen.getByTestId('mode-toggle'));
    expect(screen.getAllByText('Sandboxed')).toHaveLength(2);
    expect(screen.getByText('Unrestricted')).toBeInTheDocument();
    expect(screen.queryByText(/Plan mode/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Bypass permissions/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Ask permission/i)).not.toBeInTheDocument();
  });

  it('describes both profiles and states the Unrestricted risk explicitly', async () => {
    const user = userEvent.setup();
    render(<ModeControl />);
    await user.click(screen.getByTestId('mode-toggle'));

    expect(
      screen.getByText('Contained to approved workspace paths; asks before risky actions'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Risk: can read, change, and delete files anywhere your account can access; explicit blocks and safety floors still apply',
      ),
    ).toBeInTheDocument();
  });

  it('blocks pointer activation and exposes the disabled state through native ARIA semantics', async () => {
    const user = userEvent.setup();
    render(<ModeControl disabled />);
    const toggle = screen.getByTestId('mode-toggle');

    expect(toggle).toBeDisabled();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await user.click(toggle);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(useChatSettingsStore.getState().requestedAccessMode).toBe('sandboxed');
  });

  it('blocks keyboard activation after becoming disabled', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<ModeControl />);
    const toggle = screen.getByTestId('mode-toggle');
    toggle.focus();

    rerender(<ModeControl disabled />);
    await user.keyboard('{Enter} ');

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(useChatSettingsStore.getState().requestedAccessMode).toBe('sandboxed');
  });

  it('closes an open menu on disable and rejects its stale selection', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<ModeControl />);
    await user.click(screen.getByTestId('mode-toggle'));
    const staleUnrestrictedOption = screen.getByRole('menuitemradio', {
      name: /Unrestricted/,
    });

    rerender(<ModeControl disabled />);

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(screen.getByTestId('mode-toggle')).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(staleUnrestrictedOption);
    expect(useChatSettingsStore.getState().requestedAccessMode).toBe('sandboxed');
    expect(screen.queryByTestId('unrestricted-consent-dialog')).not.toBeInTheDocument();
  });

  // ─── #587 Phase B (D3): consent-on-switch ──────────────────────────────────

  it('first switch to Unrestricted opens the consent dialog and does NOT change the request yet', async () => {
    const user = userEvent.setup();
    render(<ModeControl />);
    await waitFor(() => expect(useUnrestrictedConsentStore.getState().state).not.toBeNull());

    await user.click(screen.getByTestId('mode-toggle'));
    await user.click(screen.getByText('Unrestricted'));

    expect(screen.getByTestId('unrestricted-consent-dialog')).toBeInTheDocument();
    expect(useChatSettingsStore.getState().requestedAccessMode).toBe('sandboxed');
    expect(invokeMock).not.toHaveBeenCalledWith('acknowledge_unrestricted_consent', expect.anything());
  });

  it('the consent dialog names the outward-facing stakes and what stays protected', async () => {
    const user = userEvent.setup();
    render(<ModeControl />);
    await waitFor(() => expect(useUnrestrictedConsentStore.getState().state).not.toBeNull());
    await user.click(screen.getByTestId('mode-toggle'));
    await user.click(screen.getByText('Unrestricted'));

    const consequences = screen.getByTestId('unrestricted-consent-consequences');
    expect(consequences).toHaveTextContent(/delete files/i);
    expect(consequences).toHaveTextContent(/email/i);
    expect(consequences).toHaveTextContent(/Slack/);
    expect(consequences).toHaveTextContent(/calendar/i);
    expect(screen.getByTestId('unrestricted-consent-kept')).toHaveTextContent(/block rules/i);
  });

  it('Keep Sandboxed leaves the request untouched and records nothing', async () => {
    const user = userEvent.setup();
    render(<ModeControl />);
    await waitFor(() => expect(useUnrestrictedConsentStore.getState().state).not.toBeNull());
    await user.click(screen.getByTestId('mode-toggle'));
    await user.click(screen.getByText('Unrestricted'));

    await user.click(screen.getByTestId('unrestricted-consent-cancel'));

    await waitFor(() =>
      expect(screen.queryByTestId('unrestricted-consent-dialog')).not.toBeInTheDocument(),
    );
    expect(useChatSettingsStore.getState().requestedAccessMode).toBe('sandboxed');
    expect(invokeMock).not.toHaveBeenCalledWith('acknowledge_unrestricted_consent', expect.anything());
    expect(screen.getByTestId('mode-toggle')).toHaveTextContent('Sandboxed');
  });

  it('acknowledging records the receipt through Rust, then switches the request', async () => {
    const user = userEvent.setup();
    render(<ModeControl />);
    await waitFor(() => expect(useUnrestrictedConsentStore.getState().state).not.toBeNull());
    await user.click(screen.getByTestId('mode-toggle'));
    await user.click(screen.getByText('Unrestricted'));

    await user.click(screen.getByTestId('unrestricted-consent-accept'));

    await waitFor(() =>
      expect(useChatSettingsStore.getState().requestedAccessMode).toBe('unrestricted'),
    );
    expect(invokeMock).toHaveBeenCalledWith('acknowledge_unrestricted_consent', {
      copyDigest: expect.stringMatching(/^fnv1a32-[0-9a-f]{8}$/),
    });
    expect(useUnrestrictedConsentStore.getState().state?.acknowledged).toBe(true);
    expect(screen.getByTestId('mode-toggle')).toHaveTextContent('Unrestricted');
    expect(screen.queryByTestId('unrestricted-consent-dialog')).not.toBeInTheDocument();
  });

  it('with a current receipt, switching to Unrestricted is immediate — no repeated nagging', async () => {
    mockRuntime({
      consent: {
        consentVersion: 1,
        identityAvailable: true,
        acknowledged: true,
        acknowledgedAt: '2026-09-01T00:00:00Z',
        userIdentity: 'uid-1',
      },
    });
    const user = userEvent.setup();
    render(<ModeControl />);
    await waitFor(() => expect(useUnrestrictedConsentStore.getState().state?.acknowledged).toBe(true));

    await user.click(screen.getByTestId('mode-toggle'));
    await user.click(screen.getByText('Unrestricted'));

    expect(screen.queryByTestId('unrestricted-consent-dialog')).not.toBeInTheDocument();
    expect(useChatSettingsStore.getState().requestedAccessMode).toBe('unrestricted');
    expect(screen.getByTestId('mode-toggle')).toHaveTextContent('Unrestricted');
  });

  it('a persisted Unrestricted request without a receipt shows consent-needed and an honest effective mode', async () => {
    useChatSettingsStore.getState().setAccessMode('unrestricted');
    const user = userEvent.setup();
    render(<ModeControl />);

    await waitFor(() => {
      expect(screen.getByTestId('mode-toggle')).toHaveTextContent('Sandboxed (consent needed)');
    });
    expect(screen.getByTestId('mode-toggle')).toHaveAccessibleName(
      /Requested mode: unrestricted\. Effective mode: sandboxed\./,
    );
    await user.click(screen.getByTestId('mode-toggle'));
    expect(screen.getByRole('status')).toHaveTextContent(/have not acknowledged/i);
  });

  it('surfaces a recording failure inside the dialog and keeps Sandboxed', async () => {
    mockRuntime({ acknowledgeError: 'Sign in before enabling Unrestricted access' });
    const user = userEvent.setup();
    render(<ModeControl />);
    await waitFor(() => expect(useUnrestrictedConsentStore.getState().state).not.toBeNull());
    await user.click(screen.getByTestId('mode-toggle'));
    await user.click(screen.getByText('Unrestricted'));

    await user.click(screen.getByTestId('unrestricted-consent-accept'));

    await waitFor(() =>
      expect(screen.getByTestId('unrestricted-consent-error')).toHaveTextContent(/Sign in/),
    );
    expect(useChatSettingsStore.getState().requestedAccessMode).toBe('sandboxed');
  });

  it('subscribes to the Rust reduced-mode event so the label tracks what actually ran', async () => {
    render(<ModeControl />);
    await waitFor(() => expect(listenMock).toHaveBeenCalledWith('orion://access-mode/reduced', expect.any(Function)));
  });

  it('shows requested versus effective mode when runtime forces safety', async () => {
    mockRuntime({
      rollout: { enabled: true, forceSandboxed: true, revision: 2 },
      consent: {
        consentVersion: 1,
        identityAvailable: true,
        acknowledged: true,
        acknowledgedAt: '2026-09-01T00:00:00Z',
        userIdentity: 'uid-1',
      },
    });
    useChatSettingsStore.getState().setAccessMode('unrestricted');
    const user = userEvent.setup();
    render(<ModeControl />);
    await waitFor(() => {
      expect(screen.getByTestId('mode-toggle')).toHaveTextContent('Sandboxed (forced)');
    });
    await user.click(screen.getByTestId('mode-toggle'));
    expect(screen.getByRole('status')).toHaveTextContent(
      'Unrestricted is requested, but the runtime safety switch is enforcing Sandboxed.',
    );
    expect(screen.getByTestId('mode-toggle')).toHaveAccessibleName(
      /Requested mode: unrestricted\. Effective mode: sandboxed\./,
    );
  });
});
