/**
 * AppShell - New Session Button Tests
 * Epic 5 Plan 3: Session UI Polish
 *
 * 2026-06-10 (home merge): New Session now creates an EPHEMERAL session —
 * no DB write, no createSession IPC, no recents prepend. The session persists
 * via ensure_session_row on the first successful delta (promoteEphemeral).
 * A click that never sends leaves no trace.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import React from 'react';

// =============================================================================
// vi.hoisted — define mock functions that both vi.mock factories and tests need
// =============================================================================
const {
  _ms,
  mockSetActiveSession,
  mockSetRecentSessions,
  mockCreateSession,
  mockReset,
  mockCancel,
  mockSend,
  mockConfirm,
  mockStreamingRef,
} = vi.hoisted(() => {
  // Inline mock-store factory (hoisted so available in vi.mock)
  function _ms<T extends Record<string, unknown>>(d: T) {
    const s = { ...d };
    const fn = vi.fn((selectorOrVoid?: unknown) => {
      if (typeof selectorOrVoid === 'function') {
        return (selectorOrVoid as (state: T) => unknown)(s);
      }
      return s;
    }) as ReturnType<typeof vi.fn> & {
      getState: ReturnType<typeof vi.fn>;
      setState: ReturnType<typeof vi.fn>;
      subscribe: ReturnType<typeof vi.fn>;
      destroy: ReturnType<typeof vi.fn>;
    };
    fn.getState = vi.fn(() => s);
    fn.setState = vi.fn();
    fn.subscribe = vi.fn(() => vi.fn());
    fn.destroy = vi.fn();
    return fn;
  }

  const mockReset = vi.fn();
  const mockCancel = vi.fn().mockResolvedValue(undefined);
  const mockSend = vi.fn().mockResolvedValue(undefined);

  // Mutable ref for streaming state that tests can modify
  const mockStreamingRef = {
    messages: [] as Array<{ id: string; role: string; content: string; timestamp: number }>,
    isStreaming: false,
  };

  return {
    _ms,
    mockSetActiveSession: vi.fn(),
    mockSetRecentSessions: vi.fn(),
    mockCreateSession: vi
      .fn()
      .mockResolvedValue({ sessionId: 'ses_new_123', conversationId: 'conv_new_123' }),
    mockReset,
    mockCancel,
    mockSend,
    mockConfirm: vi.fn(),
    mockStreamingRef,
  };
});

// Install confirm mock
global.confirm = mockConfirm;

// =============================================================================
// Mocks
// =============================================================================

// AppShell provider/guard mocks (vault, para, config guard)
import {
  mockAppConfigGuard,
  mockKillSwitchOverlay,
  mockUpdateRequiredOverlay,
  mockVaultProvider,
  mockParaProvider,
  mockOnboardingTourStore,
} from '../../../helpers/appshell-mocks';

vi.mock('@/hooks/useAppConfigGuard', () => mockAppConfigGuard());
vi.mock('@/components/modals/KillSwitchOverlay', () => mockKillSwitchOverlay());
vi.mock('@/components/modals/UpdateRequiredOverlay', () => mockUpdateRequiredOverlay());
vi.mock('@/components/providers/VaultProvider', () => mockVaultProvider());
vi.mock('@/components/providers/ParaProvider', () => mockParaProvider());
vi.mock('@/stores/onboardingTourStore', () => mockOnboardingTourStore());
vi.mock('@/components/onboarding/OnboardingGate', () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn().mockResolvedValue([]),
}));

vi.mock('@/db', () => ({
  db: {
    init: vi.fn(),
    execute: vi.fn(),
    select: vi.fn().mockResolvedValue([]),
    close: vi.fn(),
    getState: vi.fn(() => 'connected'),
    getConfig: vi.fn(() => null),
    healthCheck: vi.fn().mockResolvedValue({ initialized: true }),
  },
  OrionDatabase: vi.fn(),
  getDatabase: vi
    .fn()
    .mockResolvedValue({ execute: vi.fn(), select: vi.fn().mockResolvedValue([]) }),
  resetDatabase: vi.fn(),
  setDatabase: vi.fn(),
  initializeDatabase: vi.fn().mockResolvedValue({
    walEnabled: true,
    foreignKeysEnabled: true,
    journalMode: 'wal',
    tablesCreated: [],
  }),
  initializeDatabaseWithConnection: vi.fn(),
  verifyConfig: vi.fn(() => ({ valid: true, errors: [] })),
}));

vi.mock('@/components/providers/DatabaseProvider', () => ({
  DatabaseProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useDatabaseStatus: () => ({ state: { status: 'ready' as const }, retry: async () => {} }),
}));

vi.mock('@/stores/authStore', () => ({
  useAuthStore: _ms({
    user: { uid: 'u1', email: 'test@test.com', displayName: 'Test', photoURL: null },
    loading: false,
    error: null,
    idToken: 'tok',
    setUser: vi.fn(),
    setLoading: vi.fn(),
    setError: vi.fn(),
    setIdToken: vi.fn(),
    signOut: vi.fn(),
  }),
}));


vi.mock('@/components/auth/SignInScreen', () => ({
  SignInScreen: () => <div data-testid="sign-in-screen">Sign In</div>,
}));

vi.mock('@/hooks', () => ({
  useBreakpoint: () => ({
    isSidebarCollapsed: false,
    isSidebarOverlay: false,
    isCanvasOverlay: false,
    isCanvasFullWidth: false,
  }),
  useKeyboardShortcuts: vi.fn(),
}));

vi.mock('@/stores/layoutStore', () => ({
  isCanvasSuppressedView: vi.fn(() => false),
  useLayoutStore: _ms({
    isSidebarOverlayOpen: false,
    closeSidebarOverlay: vi.fn(),
    toggleSidebarOverlay: vi.fn(),
    isSidebarManuallyCollapsed: false,
    isContextSidebarCollapsed: true,
    viewMode: 'chat' as const,
    setViewMode: vi.fn(),
    toggleSidebar: vi.fn(),
    expandSidebar: vi.fn(),
    collapseSidebar: vi.fn(),
    openSidebarOverlay: vi.fn(),
    toggleContextSidebar: vi.fn(),
    expandContextSidebar: vi.fn(),
    collapseContextSidebar: vi.fn(),
    isDailySidebarCollapsed: false,
    toggleDailySidebar: vi.fn(),
  }),
}));

vi.mock('@/stores/canvasStore', () => ({
  useCanvasStore: _ms({
    isCanvasOpen: false,
    isCanvasFullscreen: false,
    mode: null,
    activeFile: null,
    openTabs: [],
    activeTabId: null,
    isDirty: false,
    lastSaved: null,
    toggleCanvasFullscreen: vi.fn(),
    switchTab: vi.fn(),
    removeTab: vi.fn(),
  }),
  switchCanvasSession: vi.fn(),
}));

vi.mock('@/stores/commandCenterStore', () => ({
  useCommandCenterStore: _ms({
    pendingAskUsers: [],
    addAskUser: vi.fn(),
    removeAskUser: vi.fn(),
    clearAskUsersForSession: vi.fn(),
  }),
}));

vi.mock('@/stores/pendingPromptStore', () => ({
  usePendingPromptStore: _ms({ pending: null, setPending: vi.fn(), consume: vi.fn() }),
}));

vi.mock('@/stores/projectStore', () => ({
  useProjectStore: _ms({
    currentProjectId: null,
    isViewingProjectLanding: false,
    allProjects: [],
    isLoading: false,
    error: null,
    setCurrentProjectId: vi.fn(),
    enterProjectView: vi.fn(),
    exitProjectView: vi.fn(),
    loadAllProjects: vi.fn(),
  }),
}));

vi.mock('@/stores/billingStore', () => ({
  useBillingStore: _ms({
    data: { subscription: { subscribed: true } },
    fetchUsage: vi.fn(),
    startBalancePolling: vi.fn(),
    stopBalancePolling: vi.fn(),
  }),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('react-resizable-panels', () => ({
  Group: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Panel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  useDefaultLayout: () => ({ defaultLayout: undefined, onLayoutChanged: vi.fn() }),
  useGroupRef: () => ({ current: null }),
}));

vi.mock('@/lib/ipc/session', () => ({
  getProjectSessionCounts: vi.fn().mockResolvedValue([]),
}));

vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: _ms({
    activeSession: null,
    isLoadingSession: false,
    sessionError: null,
    recentSessions: [],
    isLoadingRecent: false,
    activeRequests: new Map(),
    setActiveSession: mockSetActiveSession,
    setRecentSessions: mockSetRecentSessions,
  }),
}));

vi.mock('@/components/providers/StreamingProvider', () => {
  // Shared snapshot builder — serves the legacy context (ChatColumnHost) AND
  // the stable-store path (useStreamingStore/useStreamingSelector) that
  // AppShellContent + side-effect hooks now consume.
  const getSnapshot = () => ({
    stateValue: 'idle',
    messages: mockStreamingRef.messages,
    isStreaming: mockStreamingRef.isStreaming,
    isSending: false,
    error: null,
    toolUses: [],
    session: null,
    saveError: null,
    currentThinking: '',
    retryAttempt: 0,
    send: mockSend,
    cancel: mockCancel,
    retry: vi.fn(),
    reset: mockReset,
    clearSaveError: vi.fn(),
    loadMessages: vi.fn(),
    isSessionReady: false,
    pendingPermissions: [],
    respondToPermission: vi.fn(),
    activityStream: [],
    subAgents: [],
    lastAgentId: null,
    streamingOutputTokens: 0,
    contextInputTokens: 0,
    contextTokenBreakdown: null,
    activeQuestion: null,
    respondToQuestion: vi.fn(),
    pendingMessages: [],
    queueSize: 0,
    isQueueFull: false,
    queueOverflow: false,
    clearQueue: vi.fn(),
    removeFromQueue: vi.fn(),
    queuePreservedOnError: false,
    lastCompactBoundary: null,
    lastTraceId: null,
    setPendingClear: vi.fn(),
    pendingClearCommand: false,
  });
  return {
    useStreamingContext: getSnapshot,
    useStreamingStore: () => ({
      getSnapshot,
      subscribe: () => () => {},
      _notify: () => {},
    }),
    useStreamingSelector: (selector: (s: ReturnType<typeof getSnapshot>) => unknown) =>
      selector(getSnapshot()),
    shallowArrayEqual: (a: readonly unknown[], b: readonly unknown[]) =>
      a === b || (a.length === b.length && a.every((v, i) => Object.is(v, b[i]))),
  };
});

vi.mock('@/hooks/useSessionLoader', () => ({
  useSessionLoader: vi.fn(),
  RECENT_SESSIONS_LIMIT: 10,
}));
vi.mock('@/hooks/useCanvasToolInterceptor', () => ({ useCanvasToolInterceptor: vi.fn() }));
vi.mock('@/hooks/useHeartbeatAlerts', () => ({ useHeartbeatAlerts: vi.fn() }));
vi.mock('@/hooks/useUpdateChecker', () => ({
  useUpdateChecker: () => ({ available: false, version: null }),
}));
vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('@/lib/ipc/conversation', () => ({
  createSession: (...args: unknown[]) => mockCreateSession(...args),
  getOrCreateConversation: vi.fn().mockResolvedValue('conv_123'),
  saveConversationTurn: vi.fn().mockResolvedValue(undefined),
  updateSdkSessionId: vi.fn().mockResolvedValue(undefined),
  formatTimestamp: vi.fn((ts: number) => new Date(ts).toISOString()),
}));

// Import after mocks
import { AppShell } from '@/components/layout/AppShell';
// Mocked stores — tests mutate the mock state object returned by getState()
import { useSessionStore } from '@/stores/sessionStore';
import { useLayoutStore } from '@/stores/layoutStore';
import { useProjectStore } from '@/stores/projectStore';

/** Mutate the mocked session store's activeSession (the _ms state object is mutable) */
function setMockActiveSession(session: Record<string, unknown> | null) {
  (useSessionStore.getState() as { activeSession: unknown }).activeSession = session;
}

// =============================================================================
// Test Suite
// =============================================================================

describe('AppShell - New Session Button (Bug #1 Fix)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStreamingRef.messages = []; // Start with empty messages
    mockStreamingRef.isStreaming = false;
    mockConfirm.mockReturnValue(true);
  });

  afterEach(() => {
    cleanup();
  });

  // ---------------------------------------------------------------------------
  // Bug #1: New Session Button Does Nothing When Chat Empty
  // ---------------------------------------------------------------------------

  describe('New Session with empty chat (Bug #1 Fix)', () => {
    it('creates session without confirmation when messages.length === 0', async () => {
      mockStreamingRef.messages = []; // Empty chat

      render(<AppShell />);

      // Find and click the new session button
      const newSessionButton = screen.getAllByRole('button', { name: /new/i })[0];
      fireEvent.click(newSessionButton);

      // Wait for async operations
      await waitFor(() => {
        // Should NOT show confirmation dialog (nothing to lose)
        expect(mockConfirm).not.toHaveBeenCalled();

        // Ephemeral contract: NO DB write on click
        expect(mockCreateSession).not.toHaveBeenCalled();
        expect(mockSetActiveSession).toHaveBeenCalledWith(
          expect.objectContaining({ type: 'adhoc', ephemeral: true }),
        );
      });

      // TIGER-3: reset() should NOT be called - setActiveSession triggers effect
      // which handles session transition via new StreamingSession instance
      // The old messages are in the old actor, new session gets fresh state
      expect(mockReset).not.toHaveBeenCalled();

      // Should update session store (this triggers the wrapper effect)
      expect(mockSetActiveSession).toHaveBeenCalled();
    });

    it('does not require confirmation when starting fresh', async () => {
      mockStreamingRef.messages = [];

      render(<AppShell />);

      const newSessionButton = screen.getAllByRole('button', { name: /new/i })[0];
      fireEvent.click(newSessionButton);

      await waitFor(() => {
        expect(mockConfirm).not.toHaveBeenCalled();
      });
    });

    it('creates an ephemeral session (no DB write) even when chat is empty', async () => {
      mockStreamingRef.messages = [];

      render(<AppShell />);

      const newSessionButton = screen.getAllByRole('button', { name: /new/i })[0];
      fireEvent.click(newSessionButton);

      await waitFor(() => {
        expect(mockSetActiveSession).toHaveBeenCalledWith(
          expect.objectContaining({
            id: expect.stringMatching(/^orion-adhoc-/),
            type: 'adhoc',
            ephemeral: true,
          }),
        );
      });

      // No DB row until the first successful delta promotes it
      expect(mockCreateSession).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // TIGER-7 FIX: No confirmation dialog - previous messages preserved in DB
  // ---------------------------------------------------------------------------

  describe('New Session with messages (TIGER-7: No Confirmation)', () => {
    it('creates session immediately without confirmation when messages exist', async () => {
      mockStreamingRef.messages = [
        { id: 'user_1', role: 'user', content: 'Hello', timestamp: Date.now() },
        { id: 'msg_1', role: 'assistant', content: 'Hi', timestamp: Date.now() },
      ];

      render(<AppShell />);

      const newSessionButton = screen.getAllByRole('button', { name: /new/i })[0];
      fireEvent.click(newSessionButton);

      await waitFor(() => {
        // No confirmation dialog - ephemeral session activated immediately
        expect(mockConfirm).not.toHaveBeenCalled();
        expect(mockSetActiveSession).toHaveBeenCalledWith(
          expect.objectContaining({ type: 'adhoc', ephemeral: true }),
        );
      });
    });

    it('creates session even with existing messages (no confirmation needed)', async () => {
      mockStreamingRef.messages = [
        { id: 'user_1', role: 'user', content: 'Hello', timestamp: Date.now() },
      ];

      render(<AppShell />);

      const newSessionButton = screen.getAllByRole('button', { name: /new/i })[0];
      fireEvent.click(newSessionButton);

      await waitFor(() => {
        // TIGER-7: No confirmation - ephemeral session activated directly
        expect(mockConfirm).not.toHaveBeenCalled();
        expect(mockSetActiveSession).toHaveBeenCalled();
      });

      // TIGER-3: reset() should NOT be called - setActiveSession triggers effect
      expect(mockReset).not.toHaveBeenCalled();
      expect(mockSetActiveSession).toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // TIGER-9: Background Streaming - Old session continues in background
  // ---------------------------------------------------------------------------

  describe('New Session during streaming (TIGER-9: Background Streaming)', () => {
    it('does NOT cancel streaming - old session continues in background', async () => {
      mockStreamingRef.messages = [
        { id: 'user_1', role: 'user', content: 'Hello', timestamp: Date.now() },
      ];
      mockStreamingRef.isStreaming = true;

      render(<AppShell />);

      const newSessionButton = screen.getAllByRole('button', { name: /new/i })[0];
      fireEvent.click(newSessionButton);

      await waitFor(() => {
        // TIGER-9: Should NOT cancel - let old session stream in background
        expect(mockCancel).not.toHaveBeenCalled();
        // New ephemeral session activated immediately
        expect(mockSetActiveSession).toHaveBeenCalled();
      });
    });

    it('creates new session without confirmation during streaming (TIGER-7 + TIGER-9)', async () => {
      mockStreamingRef.messages = [
        { id: 'user_1', role: 'user', content: 'Hello', timestamp: Date.now() },
        { id: 'msg_1', role: 'assistant', content: 'Partial...', timestamp: Date.now() },
      ];
      mockStreamingRef.isStreaming = true;

      render(<AppShell />);

      const newSessionButton = screen.getAllByRole('button', { name: /new/i })[0];
      fireEvent.click(newSessionButton);

      await waitFor(() => {
        // No confirmation (TIGER-7)
        expect(mockConfirm).not.toHaveBeenCalled();
        // No cancel (TIGER-9) - old session streams in background
        expect(mockCancel).not.toHaveBeenCalled();
        // New ephemeral session activated
        expect(mockSetActiveSession).toHaveBeenCalled();
      });
    });
  });

  // ---------------------------------------------------------------------------
  // Error Handling
  // ---------------------------------------------------------------------------

  describe('Ephemeral contract (2026-06-10 home merge)', () => {
    it('never writes a DB row on click — createSession IPC is not invoked', async () => {
      mockStreamingRef.messages = [
        { id: 'user_1', role: 'user', content: 'Hello', timestamp: Date.now() },
      ];

      render(<AppShell />);

      const newSessionButton = screen.getAllByRole('button', { name: /new/i })[0];
      fireEvent.click(newSessionButton);

      await waitFor(() => {
        expect(mockSetActiveSession).toHaveBeenCalled();
      });
      expect(mockCreateSession).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // Session Store Updates
  // ---------------------------------------------------------------------------

  describe('Session store updates', () => {
    it('sets active session with correct structure', async () => {
      mockStreamingRef.messages = [];

      render(<AppShell />);

      const newSessionButton = screen.getAllByRole('button', { name: /new/i })[0];
      fireEvent.click(newSessionButton);

      await waitFor(() => {
        expect(mockSetActiveSession).toHaveBeenCalledWith(
          expect.objectContaining({
            id: expect.stringMatching(/^orion-adhoc-/),
            type: 'adhoc',
            messageCount: 0,
            messages: [],
            ephemeral: true,
          }),
        );
      });
    });

    it('does NOT add the ephemeral session to recents (promotion does that)', async () => {
      mockStreamingRef.messages = [];

      render(<AppShell />);

      const newSessionButton = screen.getAllByRole('button', { name: /new/i })[0];
      fireEvent.click(newSessionButton);

      await waitFor(() => {
        expect(mockSetActiveSession).toHaveBeenCalled();
      });

      // RECENT stays junk-free: the session enters the list only when
      // promoteEphemeral persists it on the first successful delta.
      expect(mockSetRecentSessions).not.toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // RC-1: The guard reads STORE truth (ephemeral flag), never the machine
  // snapshot — the snapshot hydrates asynchronously on session switch and reads
  // 0 messages during the window, which made New Session a silent no-op from a
  // persisted session WITH history.
  // ---------------------------------------------------------------------------

  describe('RC-1: guard uses ephemeral flag, not machine snapshot', () => {
    afterEach(() => {
      setMockActiveSession(null);
    });

    it('creates a fresh ephemeral from a PERSISTED session even when the machine snapshot is empty (regression)', async () => {
      // Persisted session (ephemeral undefined) + hydration window (0 machine messages)
      setMockActiveSession({
        id: 'orion-daily-2026-07-06',
        conversationId: 'conv-daily',
        displayName: 'Daily',
        type: 'daily',
        lastActive: '2026-07-06T09:00:00Z',
        messageCount: 12,
        messages: [],
      });
      mockStreamingRef.messages = []; // the stale-snapshot window

      render(<AppShell />);
      fireEvent.click(screen.getAllByRole('button', { name: /new/i })[0]);

      await waitFor(() => {
        // Previously: silent no-op. Now: unconditional fresh ephemeral.
        expect(mockSetActiveSession).toHaveBeenCalledWith(
          expect.objectContaining({
            id: expect.stringMatching(/^orion-adhoc-/),
            ephemeral: true,
          }),
        );
      });
      expect(mockCreateSession).not.toHaveBeenCalled();
    });

    it('reuses an unsent ephemeral session — view reset only, no new session', async () => {
      setMockActiveSession({
        id: 'orion-adhoc-unsent',
        conversationId: 'conv_adhoc-unsent',
        displayName: 'Session at 09:00',
        type: 'adhoc',
        lastActive: '2026-07-06T09:00:00Z',
        messageCount: 0,
        ephemeral: true,
        messages: [],
      });

      render(<AppShell />);
      fireEvent.click(screen.getAllByRole('button', { name: /new/i })[0]);

      await waitFor(() => {
        expect(useLayoutStore.getState().setViewMode).toHaveBeenCalledWith('chat');
      });
      expect(useProjectStore.getState().exitProjectView).toHaveBeenCalled();
      // Reuse path: no replacement session is created
      expect(mockSetActiveSession).not.toHaveBeenCalled();
      expect(mockCreateSession).not.toHaveBeenCalled();
    });

    it('creates a fresh ephemeral from an unpromoted ephemeral session that already has messages', async () => {
      setMockActiveSession({
        id: 'orion-adhoc-failed',
        conversationId: 'conv_adhoc-failed',
        displayName: 'Session at 09:00',
        type: 'adhoc',
        lastActive: '2026-07-06T09:00:00Z',
        messageCount: 0,
        ephemeral: true,
        messages: [],
      });
      mockStreamingRef.messages = [
        { id: 'user_1', role: 'user', content: '/onboarding', timestamp: Date.now() },
      ];

      render(<AppShell />);
      fireEvent.click(screen.getAllByRole('button', { name: /new/i })[0]);

      await waitFor(() => {
        expect(mockSetActiveSession).toHaveBeenCalledWith(
          expect.objectContaining({
            id: expect.stringMatching(/^orion-adhoc-/),
            ephemeral: true,
          }),
        );
      });
      expect(mockCreateSession).not.toHaveBeenCalled();
    });

    it('creates a fresh ephemeral from a promoted (sent) session', async () => {
      setMockActiveSession({
        id: 'orion-adhoc-promoted',
        conversationId: 'conv_adhoc-promoted',
        displayName: 'Session at 08:00',
        type: 'adhoc',
        lastActive: '2026-07-06T08:00:00Z',
        messageCount: 2,
        ephemeral: false, // promoted on first delta
        messages: [],
      });
      mockStreamingRef.messages = [
        { id: 'user_1', role: 'user', content: 'Hello', timestamp: Date.now() },
      ];

      render(<AppShell />);
      fireEvent.click(screen.getAllByRole('button', { name: /new/i })[0]);

      await waitFor(() => {
        expect(mockSetActiveSession).toHaveBeenCalledWith(
          expect.objectContaining({
            id: expect.stringMatching(/^orion-adhoc-/),
            ephemeral: true,
          }),
        );
      });
    });
  });

  // ---------------------------------------------------------------------------
  // Accessibility
  // ---------------------------------------------------------------------------

  describe('Accessibility', () => {
    it('new session button has accessible name', () => {
      mockStreamingRef.messages = [];

      render(<AppShell />);

      const button = screen.getByTestId('new-session-button');
      expect(button).toBeInTheDocument();
      // Verify it has an accessible name (from text content or aria-label)
      expect(button.textContent || button.getAttribute('aria-label')).toBeTruthy();
    });

    it('new session button is focusable', () => {
      mockStreamingRef.messages = [];

      render(<AppShell />);

      const button = screen.getByTestId('new-session-button');
      button.focus();
      expect(document.activeElement).toBe(button);
    });
  });
});
