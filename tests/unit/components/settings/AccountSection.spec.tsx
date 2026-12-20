/**
 * AccountSection tests (settings-v3 Phase 1 — Account page).
 *
 * Covers: profile card from real auth/billing data, display-name + timezone
 * draft editing with the sticky save bar, read-only email, Google-only
 * sign-in (Fiction Ledger — no GitHub, no "Add another provider"), the
 * Devices block moved in from Advanced, the honest LOCAL sign-out, the
 * delete-account support stub, and the ABSENCE of hidden controls (Working
 * hours, Language) per the never-render-unwired guardrail.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

// ── Store mocks (selector-invoking fakes) ──────────────────────────────────
const authState = {
  user: {
    uid: 'u1',
    email: 'tester@example.com',
    displayName: 'Test User',
    photoURL: null,
  } as {
    uid: string;
    email: string | null;
    displayName: string | null;
    photoURL: string | null;
  } | null,
};
vi.mock('@/stores/authStore', () => ({
  useAuthStore: (selector: (s: typeof authState) => unknown) => selector(authState),
}));

const fetchUsageMock = vi.fn();
const billingState = {
  data: { subscription: { subscribed: true, status: 'active', tier: 'pro' } },
  fetchUsage: fetchUsageMock,
};
vi.mock('@/stores/billingStore', () => ({
  useBillingStore: (selector: (s: typeof billingState) => unknown) => selector(billingState),
}));

const vaultState = { paths: { vaultRoot: '/Users/test/Orion/vaults/u1' } };
vi.mock('@/stores/vaultStore', () => ({
  useVaultStore: (selector: (s: typeof vaultState) => unknown) => selector(vaultState),
}));

// ── IPC mocks ───────────────────────────────────────────────────────────────
const getPreferenceMock = vi.fn();
const setPreferenceMock = vi.fn();
vi.mock('@/lib/ipc/preferences', () => ({
  getPreference: (...args: unknown[]) => getPreferenceMock(...args),
  setPreference: (...args: unknown[]) => setPreferenceMock(...args),
  PREFERENCE_KEYS: { DISPLAY_NAME: 'display_name', TIMEZONE: 'timezone' },
}));

vi.mock('@/lib/ipc/device', () => ({
  getDeviceId: vi.fn().mockResolvedValue('test-device-id-1234567890'),
  resetDeviceId: vi.fn().mockResolvedValue('new-device-id'),
}));

vi.mock('@/lib/ipc/sync', () => ({
  syncStartPairing: vi.fn(),
  syncConfirmPairing: vi.fn(),
  syncGetStatus: vi.fn().mockResolvedValue({ state: 'disconnected', logCount: 0 }),
  syncDisconnect: vi.fn(),
}));

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock('qrcode.react', () => ({
  QRCodeSVG: ({ value }: { value: string }) => <div data-testid="qr-code">{value}</div>,
}));

vi.mock('@/components/pairing/PairingConfirmDialog', () => ({
  PairingConfirmDialog: () => null,
}));

vi.mock('@/components/auth/SignOutConfirmDialog', () => ({
  SignOutConfirmDialog: ({ open }: { open: boolean }) =>
    open ? <div data-testid="signout-dialog-open" /> : null,
}));

import { AccountSection } from '@/components/settings/AccountSection';

describe('AccountSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getPreferenceMock.mockResolvedValue(null);
    setPreferenceMock.mockResolvedValue(undefined);
  });

  it('renders the profile card from auth + billing data', async () => {
    render(<AccountSection />);

    const card = screen.getByTestId('account-profile-card');
    expect(card).toBeInTheDocument();
    expect(card).toHaveTextContent('Test User');
    expect(card).toHaveTextContent('tester@example.com');
    expect(card).toHaveTextContent('Pro plan');
  });

  it('loads the persisted display name and timezone on mount', async () => {
    getPreferenceMock.mockImplementation((key: string) =>
      Promise.resolve(
        key === 'display_name' ? 'Sid' : key === 'timezone' ? 'America/Chicago' : null,
      ),
    );
    render(<AccountSection />);

    await waitFor(() => {
      expect(screen.getByTestId('display-name-input')).toHaveValue('Sid');
      // The picker trigger shows the persisted zone's city label.
      expect(screen.getByTestId('timezone-picker-trigger')).toHaveTextContent('Chicago');
    });
    // No edits yet — no save bar.
    expect(screen.queryByTestId('account-save-bar')).not.toBeInTheDocument();
  });

  it('editing the display name shows the save bar; Save persists the pref', async () => {
    render(<AccountSection />);

    fireEvent.change(screen.getByTestId('display-name-input'), {
      target: { value: 'New Name' },
    });
    const saveBar = await screen.findByTestId('account-save-bar');
    expect(saveBar).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => {
      expect(setPreferenceMock).toHaveBeenCalledWith('display_name', 'New Name');
    });
    await waitFor(() => {
      expect(screen.queryByTestId('account-save-bar')).not.toBeInTheDocument();
    });
  });

  it('changing the timezone persists via the save bar', async () => {
    render(<AccountSection />);

    // Open the picker; options populate from Intl.supportedValuesOf in a
    // mount effect inside TimezonePicker.
    fireEvent.click(screen.getByTestId('timezone-picker-trigger'));
    const option = await screen.findByTestId('timezone-option-common-America/Chicago');
    fireEvent.click(option);
    await screen.findByTestId('account-save-bar');

    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => {
      expect(setPreferenceMock).toHaveBeenCalledWith('timezone', 'America/Chicago');
    });
  });

  it('whitespace-only display-name edits never arm the save bar (no-op-save wedge)', async () => {
    getPreferenceMock.mockImplementation((key: string) =>
      Promise.resolve(key === 'display_name' ? 'Sid' : null),
    );
    render(<AccountSection />);
    await waitFor(() => {
      expect(screen.getByTestId('display-name-input')).toHaveValue('Sid');
    });

    fireEvent.change(screen.getByTestId('display-name-input'), {
      target: { value: 'Sid ' },
    });
    expect(screen.queryByTestId('account-save-bar')).not.toBeInTheDocument();
  });

  it('a failed save surfaces an inline error in the save bar', async () => {
    setPreferenceMock.mockRejectedValue(new Error('ipc down'));
    render(<AccountSection />);

    fireEvent.change(screen.getByTestId('display-name-input'), {
      target: { value: 'New Name' },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Save changes' }));

    await waitFor(() => {
      expect(screen.getByTestId('account-save-error')).toBeInTheDocument();
    });
    // Still dirty — the bar stays so the user can retry.
    expect(screen.getByTestId('account-save-bar')).toBeInTheDocument();
  });

  it('Discard resets drafts and hides the save bar without persisting', async () => {
    render(<AccountSection />);

    fireEvent.change(screen.getByTestId('display-name-input'), {
      target: { value: 'Temp' },
    });
    await screen.findByTestId('account-save-bar');

    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    await waitFor(() => {
      expect(screen.queryByTestId('account-save-bar')).not.toBeInTheDocument();
    });
    expect(screen.getByTestId('display-name-input')).toHaveValue('');
    expect(setPreferenceMock).not.toHaveBeenCalled();
  });

  it('email is read-only text, not an input', () => {
    render(<AccountSection />);

    const email = screen.getByTestId('account-email');
    expect(email).toHaveTextContent('tester@example.com');
    expect(email.tagName).not.toBe('INPUT');
  });

  it('sign-in is Google-only (Fiction Ledger)', () => {
    render(<AccountSection />);

    expect(screen.getByTestId('google-signin-row')).toBeInTheDocument();
    expect(screen.getByText('Connected')).toBeInTheDocument();
    expect(screen.queryByText('GitHub')).not.toBeInTheDocument();
    expect(screen.queryByText(/add another provider/i)).not.toBeInTheDocument();
  });

  it('renders the Devices block moved in from Advanced', async () => {
    render(<AccountSection />);

    expect(screen.getByTestId('devices-block')).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText('This Mac')).toBeInTheDocument();
    });
    // Mobile Sync starts collapsed, expands on click.
    expect(screen.queryByText('Pair Mobile Device')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('mobile-sync-toggle'));
    await waitFor(() => {
      expect(screen.getByText('Pair Mobile Device')).toBeInTheDocument();
    });
  });

  it('sign out is honest-local: opens the confirm dialog, no "everywhere" claim', () => {
    render(<AccountSection />);

    expect(screen.queryByText(/sign out everywhere/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/sign out all/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('signout-button'));
    expect(screen.getByTestId('signout-dialog-open')).toBeInTheDocument();
  });

  it('delete account is a support stub with no button', () => {
    render(<AccountSection />);

    const row = screen.getByTestId('delete-account-row');
    expect(row).toHaveTextContent('Delete account');
    expect(row.querySelector('button')).toBeNull();
  });

  it('does NOT render hidden controls (Working hours, Language — no consumers)', () => {
    render(<AccountSection />);

    expect(screen.queryByText(/working hours/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/language/i)).not.toBeInTheDocument();
  });
});
