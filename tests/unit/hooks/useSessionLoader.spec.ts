/**
 * useSessionLoader Hook Unit Tests
 *
 * Story 3.9: Load Conversation on App Launch
 *
 * Test ID Convention: 3.9-HOOK-{SEQ}
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useSessionLoader } from '@/hooks/useSessionLoader';
import { useSessionStore } from '@/stores/sessionStore';

// Mock Tauri API
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

// Mock DatabaseProvider - database must be "ready" for hook to work
vi.mock('@/components/providers/DatabaseProvider', () => ({
  useDatabaseStatus: vi.fn(() => ({
    state: { status: 'ready' },
  })),
}));

// Mock getTodaysDailySession (Epic 5 TIGER-4) - returns null by default (no daily session)
// Mock createSession (TIGER-3) - for cold-start handling
vi.mock('@/lib/ipc/conversation', () => ({
  getTodaysDailySession: vi.fn().mockResolvedValue(null),
  createSession: vi.fn().mockResolvedValue('orion-adhoc-coldstart'),
}));

import { invoke } from '@tauri-apps/api/core';
import { getTodaysDailySession, createSession } from '@/lib/ipc/conversation';

// Reset store state before each test
beforeEach(() => {
  vi.clearAllMocks();
  useSessionStore.setState({
    activeSession: null,
    isLoadingSession: false,
    sessionError: null,
    recentSessions: [],
    isLoadingRecent: false,
  });
});

// =============================================================================
// Loading Behavior Tests
// =============================================================================

describe('useSessionLoader Hook', () => {
  const mockRecentSessions = [
    {
      id: 'sess_1',
      displayName: 'Daily - January 27, 2026',
      type: 'daily' as const,
      lastActive: '2026-01-27T10:00:00Z',
      messageCount: 5,
    },
    {
      id: 'sess_2',
      displayName: 'Project: Website',
      type: 'project' as const,
      lastActive: '2026-01-26T15:00:00Z',
      messageCount: 12,
    },
  ];

  const mockSession = {
    id: 'sess_1',
    displayName: 'Daily - January 27, 2026',
    type: 'daily' as const,
    lastActive: '2026-01-27T10:00:00Z',
    messageCount: 5,
    messages: [],
  };

  // 3.9-HOOK-001: Should call get_recent_sessions on mount
  it('3.9-HOOK-001: calls get_recent_sessions on mount', async () => {
    vi.mocked(invoke).mockResolvedValueOnce(mockRecentSessions);
    vi.mocked(invoke).mockResolvedValueOnce(mockSession);

    renderHook(() => useSessionLoader());

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('get_recent_sessions', { limit: 50 });
    });
  });

  // 3.9-HOOK-002: Should load most recent session
  it('3.9-HOOK-002: loads most recent session when available', async () => {
    vi.mocked(invoke).mockResolvedValueOnce(mockRecentSessions);
    vi.mocked(invoke).mockResolvedValueOnce(mockSession);

    renderHook(() => useSessionLoader());

    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('load_session', {
        sessionId: 'sess_1',
      });
    });

    await waitFor(() => {
      const state = useSessionStore.getState();
      expect(state.activeSession).toEqual(mockSession);
    });
  });

  // 3.9-HOOK-003: Should update recentSessions in store
  it('3.9-HOOK-003: updates recentSessions in store', async () => {
    vi.mocked(invoke).mockResolvedValueOnce(mockRecentSessions);
    vi.mocked(invoke).mockResolvedValueOnce(mockSession);

    renderHook(() => useSessionLoader());

    await waitFor(() => {
      const state = useSessionStore.getState();
      expect(state.recentSessions).toEqual(mockRecentSessions);
    });
  });

  // 3.9-HOOK-004: Should handle empty sessions list (TIGER-3 cold-start)
  // Updated: With TIGER-3 fix, empty sessions list triggers cold-start handling
  // which creates a default adhoc session
  it('3.9-HOOK-004: handles empty sessions list by creating default adhoc (TIGER-3)', async () => {
    // Mock: Initial get_recent_sessions returns empty
    vi.mocked(invoke).mockResolvedValueOnce([]);
    // Mock: load_session for the newly created adhoc session
    vi.mocked(invoke).mockResolvedValueOnce({
      id: 'orion-adhoc-coldstart',
      displayName: 'New Conversation',
      type: 'adhoc',
      messages: [],
    });
    // Mock: get_recent_sessions after creating session
    vi.mocked(invoke).mockResolvedValueOnce([
      {
        id: 'orion-adhoc-coldstart',
        displayName: 'New Conversation',
        type: 'adhoc',
        lastActive: '2026-01-30T12:00:00Z',
        messageCount: 0,
      },
    ]);

    renderHook(() => useSessionLoader());

    await waitFor(() => {
      const state = useSessionStore.getState();
      // TIGER-3: Cold-start creates a default session
      expect(state.activeSession).not.toBeNull();
      expect(state.activeSession?.id).toBe('orion-adhoc-coldstart');
      expect(state.isLoadingSession).toBe(false);
    });
  });

  // 3.9-HOOK-005: Should skip corrupted sessions
  it('3.9-HOOK-005: skips corrupted sessions', async () => {
    const corruptedSessions = [
      {
        ...mockRecentSessions[0],
        isCorrupted: true,
      },
    ];
    vi.mocked(invoke).mockResolvedValueOnce(corruptedSessions);

    renderHook(() => useSessionLoader());

    await waitFor(() => {
      const state = useSessionStore.getState();
      expect(state.sessionError).toBe('Previous session could not be restored');
      expect(state.isLoadingSession).toBe(false);
    });

    // Should not call load_session for corrupted session
    expect(invoke).not.toHaveBeenCalledWith('load_session', expect.anything());
  });

  // 3.9-HOOK-006: Should handle load error after retries
  it('3.9-HOOK-006: handles load error gracefully after retries exhausted', async () => {
    // Mock all 3 retry attempts to fail
    vi.mocked(invoke)
      .mockRejectedValueOnce(new Error('Network error'))
      .mockRejectedValueOnce(new Error('Network error'))
      .mockRejectedValueOnce(new Error('Network error'));

    renderHook(() => useSessionLoader());

    await waitFor(
      () => {
        const state = useSessionStore.getState();
        expect(state.sessionError).toBe('Network error');
        expect(state.isLoadingSession).toBe(false);
      },
      { timeout: 5000 }, // Allow time for retries
    );

    // Should have attempted 3 times
    expect(invoke).toHaveBeenCalledTimes(3);
  });

  // 3.9-HOOK-007: Should set loading states correctly
  it('3.9-HOOK-007: sets loading states during load', async () => {
    let resolveRecent: (value: unknown) => void;
    const recentPromise = new Promise((resolve) => {
      resolveRecent = resolve;
    });
    vi.mocked(invoke).mockReturnValueOnce(recentPromise as Promise<unknown>);
    // TIGER-3: After empty list, cold-start creates session
    vi.mocked(invoke).mockResolvedValueOnce({ id: 'coldstart', type: 'adhoc', messages: [] });
    vi.mocked(invoke).mockResolvedValueOnce([
      { id: 'coldstart', type: 'adhoc', lastActive: '2026-01-30T12:00:00Z' },
    ]);

    renderHook(() => useSessionLoader());

    // Check loading state is true initially
    expect(useSessionStore.getState().isLoadingSession).toBe(true);
    expect(useSessionStore.getState().isLoadingRecent).toBe(true);

    // Resolve and check loading completes
    resolveRecent!([]);

    await waitFor(() => {
      expect(useSessionStore.getState().isLoadingSession).toBe(false);
      expect(useSessionStore.getState().isLoadingRecent).toBe(false);
    });
  });

  // 3.9-HOOK-008: Should retry on transient failure and succeed
  it('3.9-HOOK-008: retries on transient failure and succeeds', async () => {
    // First attempt fails, second succeeds
    vi.mocked(invoke)
      .mockRejectedValueOnce(new Error('Transient error'))
      .mockResolvedValueOnce(mockRecentSessions)
      .mockResolvedValueOnce(mockSession);

    renderHook(() => useSessionLoader());

    await waitFor(
      () => {
        const state = useSessionStore.getState();
        expect(state.activeSession).toEqual(mockSession);
        expect(state.sessionError).toBeNull();
      },
      { timeout: 5000 },
    );

    // Should have retried (2 calls: 1 failed + 1 success for recent, then 1 for session)
    expect(invoke).toHaveBeenCalledTimes(3);
  });

  // 3.9-HOOK-009: Should export RECENT_SESSIONS_LIMIT constant
  it('3.9-HOOK-009: uses exported RECENT_SESSIONS_LIMIT constant', async () => {
    // Import the constant to verify it's exported
    const { RECENT_SESSIONS_LIMIT } = await import('@/hooks/useSessionLoader');
    expect(RECENT_SESSIONS_LIMIT).toBe(50);
  });

  // ===========================================================================
  // RC-3: boot restore must never clobber a session the user created while the
  // loader was awaiting IPCs (New Session / launchpad send during boot).
  // ===========================================================================

  const userTakeoverSession = {
    id: 'orion-adhoc-user',
    conversationId: 'conv_adhoc-user',
    displayName: 'Session at 09:00',
    type: 'adhoc' as const,
    lastActive: '2026-07-06T09:00:00Z',
    messageCount: 0,
    ephemeral: true,
    messages: [],
  };

  it('RC-3: aborts restore when the user creates a session mid-restore', async () => {
    let resolveLoad: (value: unknown) => void;
    vi.mocked(invoke).mockImplementation(async (cmd: unknown) => {
      if (cmd === 'get_recent_sessions') return mockRecentSessions;
      if (cmd === 'load_session') {
        return new Promise((resolve) => {
          resolveLoad = resolve;
        });
      }
      return undefined;
    });

    renderHook(() => useSessionLoader());

    // Loader is now awaiting load_session for the most-recent session
    await waitFor(() => {
      expect(invoke).toHaveBeenCalledWith('load_session', { sessionId: 'sess_1' });
    });

    // User takes over (e.g. New Session click during the boot spinner)
    useSessionStore.setState({ activeSession: userTakeoverSession });

    // The loader's IPC finally resolves with the would-be restored session
    resolveLoad!(mockSession);

    await waitFor(() => {
      expect(useSessionStore.getState().isLoadingSession).toBe(false);
    });

    // Restore yielded: the user's session was NOT replaced
    expect(useSessionStore.getState().activeSession?.id).toBe('orion-adhoc-user');
  });

  it('RC-3: cold-start yields — createSession is NOT called after user takeover', async () => {
    // Empty recents → would normally hit the cold-start createSession branch
    vi.mocked(invoke).mockResolvedValue([]);
    let resolveDaily: (value: string | null) => void;
    vi.mocked(getTodaysDailySession).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDaily = resolve;
        }),
    );

    renderHook(() => useSessionLoader());

    await waitFor(() => {
      expect(getTodaysDailySession).toHaveBeenCalled();
    });

    // User takes over while the loader awaits the daily-session lookup
    useSessionStore.setState({ activeSession: userTakeoverSession });
    resolveDaily!(null);

    await waitFor(() => {
      expect(useSessionStore.getState().isLoadingSession).toBe(false);
    });

    // Orphan-row guard: no DB row is created once the user owns the surface
    expect(createSession).not.toHaveBeenCalled();
    expect(useSessionStore.getState().activeSession?.id).toBe('orion-adhoc-user');
  });
});
