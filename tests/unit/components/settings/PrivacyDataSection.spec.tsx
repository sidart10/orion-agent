/**
 * PrivacyDataSection tests (settings-v3 Phase 1 — Privacy & Data page).
 *
 * Covers: the runtime-true promise card, the ONE telemetry toggle with
 * INVERTED key semantics (`telemetry_opt_out`: 'false' = on, 'true'/unset =
 * off — genuinely opt-IN per decision #6), where-data-lives rows from real
 * vault paths with Reveal actions, and the ABSENCE of deferred/unbacked
 * controls (export, wipe, danger zone, sample payload) per the
 * never-render-unwired guardrail.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const vaultState: {
  paths: {
    vaultRoot: string;
    profileRoot: string;
    dbPath: string;
    sdkSessionsDir: string;
    contextDir: string;
  } | null;
} = {
  paths: {
    vaultRoot: '/Users/test/Orion/vaults/u1',
    profileRoot: '/Users/test/AppData/profiles/u1',
    dbPath: '/Users/test/AppData/profiles/u1/orion.db',
    sdkSessionsDir: '/Users/test/AppData/profiles/u1/sdk-sessions',
    contextDir: '/Users/test/AppData/profiles/u1/context',
  },
};
vi.mock('@/stores/vaultStore', () => ({
  useVaultStore: (selector: (s: typeof vaultState) => unknown) => selector(vaultState),
}));

const getPreferenceMock = vi.fn();
const setPreferenceMock = vi.fn();
vi.mock('@/lib/ipc/preferences', () => ({
  getPreference: (...args: unknown[]) => getPreferenceMock(...args),
  setPreference: (...args: unknown[]) => setPreferenceMock(...args),
  PREFERENCE_KEYS: { TELEMETRY_OPT_OUT: 'telemetry_opt_out' },
}));

const revealInFinderMock = vi.fn();
vi.mock('@/lib/ipc/filesystem', () => ({
  revealInFinder: (...args: unknown[]) => revealInFinderMock(...args),
}));

const retrySentryMock = vi.fn();
vi.mock('@/lib/sentry', () => ({
  retrySentryAfterOptIn: (...args: unknown[]) => retrySentryMock(...args),
}));

vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { PrivacyDataSection } from '@/components/settings/PrivacyDataSection';

describe('PrivacyDataSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getPreferenceMock.mockResolvedValue(null);
    setPreferenceMock.mockResolvedValue(undefined);
    revealInFinderMock.mockResolvedValue(undefined);
    retrySentryMock.mockResolvedValue(undefined);
  });

  it('renders the promise card', () => {
    render(<PrivacyDataSection />);

    expect(screen.getByTestId('privacy-promise-card')).toBeInTheDocument();
    expect(screen.getByText('Private by default.')).toBeInTheDocument();
    expect(screen.getByText(/telemetry is opt-in/i)).toBeInTheDocument();
  });

  it('unset pref → toggle is OFF (opt-in default)', async () => {
    render(<PrivacyDataSection />);

    await waitFor(() => {
      expect(getPreferenceMock).toHaveBeenCalledWith('telemetry_opt_out');
    });
    const toggle = screen.getByTestId('telemetry-toggle');
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(toggle).toHaveTextContent('Off');
  });

  it("explicit 'false' row (user opted in) → toggle is ON", async () => {
    getPreferenceMock.mockResolvedValue('false');
    render(<PrivacyDataSection />);

    await waitFor(() => {
      expect(screen.getByTestId('telemetry-toggle')).toHaveAttribute('aria-checked', 'true');
    });
  });

  it("explicit 'true' row (user opted out) → toggle stays OFF", async () => {
    getPreferenceMock.mockResolvedValue('true');
    render(<PrivacyDataSection />);

    await waitFor(() => {
      expect(getPreferenceMock).toHaveBeenCalled();
    });
    expect(screen.getByTestId('telemetry-toggle')).toHaveAttribute('aria-checked', 'false');
  });

  it("toggling on persists 'false'; toggling back persists 'true' (inverted key)", async () => {
    render(<PrivacyDataSection />);

    const toggle = screen.getByTestId('telemetry-toggle');
    fireEvent.click(toggle);
    await waitFor(() => {
      expect(setPreferenceMock).toHaveBeenCalledWith('telemetry_opt_out', 'false');
    });
    expect(toggle).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(toggle);
    await waitFor(() => {
      expect(setPreferenceMock).toHaveBeenCalledWith('telemetry_opt_out', 'true');
    });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    // Opting IN re-inits crash reporting without a restart; opting out does not retry.
    expect(retrySentryMock).toHaveBeenCalledTimes(1);
  });

  it('renders where-data-lives rows from vault paths, Reveal opens the right path', async () => {
    render(<PrivacyDataSection />);

    expect(screen.getByTestId('data-row-vault')).toHaveTextContent('/Users/test/Orion/vaults/u1');
    expect(screen.getByTestId('data-row-db')).toHaveTextContent('orion.db');
    expect(screen.getByTestId('data-row-sessions')).toHaveTextContent('sdk-sessions');

    fireEvent.click(screen.getByTestId('data-row-db-reveal'));
    await waitFor(() => {
      expect(revealInFinderMock).toHaveBeenCalledWith('/Users/test/AppData/profiles/u1/orion.db');
    });
  });

  it('does NOT render unbacked controls (export, wipe, danger zone, sample payload)', () => {
    render(<PrivacyDataSection />);

    expect(screen.queryByText(/export/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/wipe/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/danger zone/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/delete/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/sample payload/i)).not.toBeInTheDocument();
  });
});
