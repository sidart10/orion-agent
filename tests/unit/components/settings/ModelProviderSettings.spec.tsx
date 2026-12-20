/**
 * Tests for ModelProviderSettings — Settings V3 Phase 2 role grid.
 *
 * Focused on the "Default per role" section (Chat + Scheduled tasks cards).
 * Provider-card rows / picker toggles have no legacy spec; this file covers
 * the NEW surface only.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';

vi.mock('@/lib/ipc/preferences', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/ipc/preferences')>('@/lib/ipc/preferences');
  return {
    ...actual,
    getPreference: vi.fn(),
    setPreference: vi.fn(),
  };
});

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));

import { ModelProviderSettings } from '@/components/settings/ModelProviderSettings';
import { getPreference, setPreference, PREFERENCE_KEYS } from '@/lib/ipc/preferences';
import { invoke } from '@tauri-apps/api/core';

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getPreference).mockResolvedValue(null);
  vi.mocked(setPreference).mockResolvedValue(undefined);
  vi.mocked(invoke).mockImplementation(async (cmd: string) => {
    if (cmd === 'check_app_config') {
      return { configuredProviders: ['claude', 'google'] };
    }
    return undefined;
  });
});

describe('ModelProviderSettings — role grid', () => {
  it('renders exactly the Chat and Scheduled-tasks role cards (no vapor roles)', async () => {
    render(<ModelProviderSettings />);

    const grid = await screen.findByTestId('model-role-grid');
    expect(screen.getByTestId('model-role-card-chat')).toBeInTheDocument();
    expect(screen.getByTestId('model-role-card-cron')).toBeInTheDocument();
    // Exactly 2 cards — Subagent/Media/Cheap have no backing preference keys.
    expect(grid.querySelectorAll('[data-testid^="model-role-card-"]')).toHaveLength(2);
    expect(screen.getByText('2 roles')).toBeInTheDocument();
  });

  it('binds the cards to the real preference keys', async () => {
    render(<ModelProviderSettings />);

    expect(
      await screen.findByTestId(`modelpicker-trigger-${PREFERENCE_KEYS.DEFAULT_MODEL}`),
    ).toBeInTheDocument();
    expect(
      screen.getByTestId(`modelpicker-trigger-${PREFERENCE_KEYS.CRON_DEFAULT_MODEL}`),
    ).toBeInTheDocument();
  });

  it('loads the persisted chat default into the Chat card', async () => {
    vi.mocked(getPreference).mockImplementation(async (key: string) =>
      key === PREFERENCE_KEYS.DEFAULT_MODEL ? 'google/gemini-2.5-flash' : null,
    );
    render(<ModelProviderSettings />);

    await waitFor(() => {
      expect(
        screen.getByTestId(`modelpicker-trigger-${PREFERENCE_KEYS.DEFAULT_MODEL}`),
      ).toHaveTextContent(/Gemini/i);
    });
  });
});
