/**
 * Tests for the AiAccountsSection cost + activity sections.
 *
 * VAL-030: a per-BYOK-provider background-cost ESTIMATE widget appears in
 * Settings → AI Accounts, explicitly labelled an estimate for background tasks
 * only (never total spend), and is excluded when no background task bills a
 * BYOK provider.
 *
 * VAL-032: an "Activity" subsection lists recent credential mutations from the
 * credential_audit_log via credentialsGetAuditLog, with a 90-day retention note
 * and ✓/✗ outcome markers.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

// =============================================================================
// Mocks — the full credentials IPC surface (incl. the new audit-log wrapper)
// and the preferences IPC the BackgroundCostSection reads.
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

vi.mock('@/lib/ipc/preferences', async (importOriginal) => {
  // Keep the real PREFERENCE_KEYS constant; stub only getPreference.
  const actual = await importOriginal<typeof import('@/lib/ipc/preferences')>();
  return { ...actual, getPreference: vi.fn() };
});

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('@tauri-apps/plugin-opener', () => ({ openUrl: vi.fn() }));

import {
  credentialsListStatus,
  credentialsGetAuditLog,
  type ProviderStatusView,
  type CredentialAuditEntry,
} from '@/lib/ipc/credentials';
import { getPreference } from '@/lib/ipc/preferences';
import { AiAccountsSection, formatRelativeTime } from '@/components/settings/AiAccountsSection';

const mockList = vi.mocked(credentialsListStatus);
const mockAuditLog = vi.mocked(credentialsGetAuditLog);
const mockGetPref = vi.mocked(getPreference);

function makeStatus(over: Partial<ProviderStatusView>): ProviderStatusView {
  return {
    provider: 'google',
    configured: false,
    maskedPreview: null,
    credentialSource: 'orionCredits',
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockList.mockResolvedValue([]);
  mockAuditLog.mockResolvedValue([]);
  // No per-task preference set → BackgroundCostSection uses the defaults.
  mockGetPref.mockResolvedValue(null);
});

// =============================================================================
// VAL-030 background-cost estimate widget — REMOVED. The widget estimated
// costs for the ambient background services (heartbeat/enrichment/…) that
// were deleted 2026-05-27 (WFS-remove-ambient-background-services); the
// section no longer exists in AiAccountsSection, so its 4 tests asserting
// `background-cost-*` testids were deleted 2026-07-03 (stale-spec fix-forward,
// Settings V3 Phase 2) rather than left permanently red.
// =============================================================================

// =============================================================================
// VAL-032 — credential activity subsection
// =============================================================================

describe('AiAccountsSection — credential activity (VAL-032)', () => {
  it('renders the Activity subsection and the 90-day retention note', async () => {
    render(<AiAccountsSection />);
    await waitFor(() =>
      expect(screen.getByTestId('credential-activity-section')).toBeInTheDocument(),
    );
    expect(screen.getByText(/kept for 90 days/i)).toBeInTheDocument();
  });

  it('shows the empty state when there is no credential history', async () => {
    mockAuditLog.mockResolvedValue([]);
    render(<AiAccountsSection />);
    await waitFor(() =>
      expect(screen.getByTestId('credential-activity-empty')).toBeInTheDocument(),
    );
  });

  it('lists recent credential mutations with ✓/✗ outcome markers', async () => {
    const rows: CredentialAuditEntry[] = [
      {
        timestamp: '2026-05-19 12:00:00',
        provider: 'anthropic',
        action: 'set',
        success: true,
      },
      {
        timestamp: '2026-05-18 09:00:00',
        provider: 'openai',
        action: 'verify',
        success: false,
      },
    ];
    mockAuditLog.mockResolvedValue(rows);
    render(<AiAccountsSection />);
    await waitFor(() => expect(screen.getAllByTestId('credential-activity-row')).toHaveLength(2));
    // A succeeded set row + a failed verify row.
    expect(screen.getByText(/Set Anthropic key/i)).toBeInTheDocument();
    expect(screen.getByText(/Verify OpenAI key/i)).toBeInTheDocument();
    expect(screen.getByLabelText('succeeded')).toBeInTheDocument();
    expect(screen.getByLabelText('failed')).toBeInTheDocument();
  });

  it('calls credentialsGetAuditLog with a row limit', async () => {
    render(<AiAccountsSection />);
    await waitFor(() => expect(mockAuditLog).toHaveBeenCalled());
    expect(mockAuditLog).toHaveBeenCalledWith(50);
  });
});

// =============================================================================
// formatRelativeTime — coarse relative timestamps
// =============================================================================

describe('formatRelativeTime', () => {
  const NOW = Date.parse('2026-05-19T12:00:00Z');

  it("renders 'just now' for a sub-minute delta", () => {
    expect(formatRelativeTime('2026-05-19T11:59:30Z', NOW)).toBe('just now');
  });

  it('renders minutes, hours, and days', () => {
    expect(formatRelativeTime('2026-05-19T11:30:00Z', NOW)).toBe('30m ago');
    expect(formatRelativeTime('2026-05-19T09:00:00Z', NOW)).toBe('3h ago');
    expect(formatRelativeTime('2026-05-17T12:00:00Z', NOW)).toBe('2d ago');
  });

  it('treats a zone-less SQLite timestamp as UTC', () => {
    // SQLite datetime('now') emits 'YYYY-MM-DD HH:MM:SS' with no zone.
    expect(formatRelativeTime('2026-05-19 11:00:00', NOW)).toBe('1h ago');
  });
});
