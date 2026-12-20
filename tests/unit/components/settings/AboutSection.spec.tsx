/**
 * Tests for AboutSection — Settings home hub (Settings V3 Phase 2).
 *
 * Focused on the Phase 2 additions: the scope-honest "Recent credential
 * activity" feed (credential audit log is the ONLY activity source) and the
 * live info rows (version from Tauri; platform row hidden outside Tauri —
 * never a mockup value). The updater flow has its own coverage via
 * useUpdateChecker and is mocked idle here.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { CredentialAuditEntry } from '@/lib/ipc/credentials';
import {
  INITIAL_UPDATE_STATE,
  type UpdateController,
} from '@/components/providers/UpdateProvider';

const mockAuditLog = vi.fn();
const mockCheck = vi.fn();
const mockInstall = vi.fn();
const mockRetry = vi.fn();
let mockUpdateController: UpdateController;

vi.mock('@/lib/ipc/credentials', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ipc/credentials')>()),
  credentialsGetAuditLog: (...args: unknown[]) => mockAuditLog(...args),
}));

vi.mock('@/components/providers/UpdateProvider', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/providers/UpdateProvider')>();
  return {
    ...actual,
    useUpdateController: () => mockUpdateController,
  };
});

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { AboutSection } from '@/components/settings/AboutSection';

function makeEntry(over: Partial<CredentialAuditEntry> = {}): CredentialAuditEntry {
  return {
    timestamp: '2026-07-03 16:20:00',
    provider: 'openai',
    action: 'set',
    success: true,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockAuditLog.mockResolvedValue([]);
  mockUpdateController = {
    state: INITIAL_UPDATE_STATE,
    check: mockCheck,
    install: mockInstall,
    retry: mockRetry,
    clearError: vi.fn(),
  } as unknown as UpdateController;
});

describe('AboutSection — hub (Phase 2)', () => {
  it('renders the jump grid with subtitles', async () => {
    render(<AboutSection />);

    const models = screen.getByTestId('about-jump-models');
    expect(within(models).getByText('AI Models')).toBeInTheDocument();
    expect(within(models).getByText('Providers and default model')).toBeInTheDocument();
  });

  it('hides the credential-activity feed when the log is empty', async () => {
    render(<AboutSection />);
    // Wait for the audit fetch to settle.
    await vi.waitFor(() => expect(mockAuditLog).toHaveBeenCalled());

    expect(screen.queryByTestId('about-credential-activity')).not.toBeInTheDocument();
    expect(screen.queryByText(/Recent credential activity/i)).not.toBeInTheDocument();
  });

  it('renders audit entries with verb + provider and a failure marker', async () => {
    mockAuditLog.mockResolvedValue([
      makeEntry(),
      makeEntry({ provider: 'google', action: 'verify', success: false }),
    ]);
    render(<AboutSection />);

    const feed = await screen.findByTestId('about-credential-activity');
    expect(within(feed).getByText('Set OpenAI key')).toBeInTheDocument();
    expect(within(feed).getByText('Verified Google key — failed')).toBeInTheDocument();
  });

  it('activity View → navigates to ai-accounts', async () => {
    const user = userEvent.setup();
    const onNavigate = vi.fn();
    mockAuditLog.mockResolvedValue([makeEntry()]);
    render(<AboutSection onNavigate={onNavigate} />);

    await user.click(await screen.findByTestId('about-activity-view-0'));

    expect(onNavigate).toHaveBeenCalledWith('ai-accounts');
  });

  it('hides the platform row outside Tauri instead of showing a mockup value', async () => {
    render(<AboutSection />);
    await vi.waitFor(() => expect(mockAuditLog).toHaveBeenCalled());

    expect(screen.queryByTestId('app-platform')).not.toBeInTheDocument();
  });

  it('renders the version row from state (never a hardcoded mockup number)', () => {
    render(<AboutSection />);

    // jsdom has no Tauri — the fallback dev version renders, not "0.5.2".
    expect(screen.getByTestId('app-version')).toHaveTextContent('0.1.0');
    expect(screen.queryByText(/0\.5\.2/)).not.toBeInTheDocument();
  });

  it('routes manual update checks through the shared controller', async () => {
    const user = userEvent.setup();
    render(<AboutSection />);

    await user.click(screen.getByTestId('check-update-btn'));

    expect(mockCheck).toHaveBeenCalledWith({ source: 'manual' });
  });

  it("shows You're up to date after a completed manual no-update check", () => {
    mockUpdateController.state = {
      ...INITIAL_UPDATE_STATE,
      status: 'upToDate',
      lastCheckSource: 'manual',
      manualCheckCompleted: true,
    };

    render(<AboutSection />);

    expect(screen.getByTestId('update-up-to-date')).toHaveTextContent("You're up to date");
  });

  it('uses the shared install action for available updates', async () => {
    const user = userEvent.setup();
    mockUpdateController.state = {
      ...INITIAL_UPDATE_STATE,
      status: 'available',
      hasKnownUpdate: true,
      updateVersion: '0.1.29',
      releaseNotes: 'Release notes',
    };

    render(<AboutSection />);
    await user.click(screen.getByTestId('install-btn'));

    expect(screen.getByTestId('release-notes')).toHaveTextContent('Release notes');
    expect(mockInstall).toHaveBeenCalledOnce();
  });

  it('shows retry and no manual download for update errors', async () => {
    const user = userEvent.setup();
    mockUpdateController.state = {
      ...INITIAL_UPDATE_STATE,
      status: 'error',
      errorSource: 'manual',
      errorKind: 'check',
      error: 'Update service unavailable',
    };

    render(<AboutSection />);
    await user.click(screen.getByTestId('retry-btn'));

    expect(screen.getByTestId('update-error')).toHaveTextContent('Update service unavailable');
    expect(mockRetry).toHaveBeenCalledOnce();
    expect(screen.queryByTestId('manual-download-btn')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /terms|privacy/i })).not.toBeInTheDocument();
  });
});
