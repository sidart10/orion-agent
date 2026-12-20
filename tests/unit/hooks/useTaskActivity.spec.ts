import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { useTaskActivity } from '@/hooks/useTaskActivity';

const mockInvoke = vi.fn();
const mockGetStreamingSession = vi.fn();
const mockSubscribe = vi.fn();
const mockGetSnapshot = vi.fn();

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

vi.mock('@/machines/streaming/actions/activity-stream', () => ({
  normalizeThinkingItems: (items: unknown[]) => items, // pass-through
}));

vi.mock('@/hooks/useStreamingSession', () => ({
  getSessionManager: () => ({
    getStreamingSession: (id: string) => mockGetStreamingSession(id),
  }),
}));

/**
 * Build a mock session with the given messages.
 * Keeps the factory generic — no hardcoded entity names.
 */
function buildMockSession(
  messages: Array<{
    id: string;
    role: 'user' | 'assistant';
    content: string;
    createdAt: string;
    activityStream?: string;
  }>,
) {
  return {
    id: 'test-session-id',
    conversationId: 'conv-test-1',
    displayName: 'Test Session',
    type: 'adhoc' as const,
    lastActive: '2026-03-13T00:00:00Z',
    messageCount: messages.length,
    messages,
  };
}

/** Build a mock streaming session with snapshot + subscribe */
function buildMockStreamingSession(activityStream: unknown[] = []) {
  const subscribers = new Set<(state: unknown) => void>();

  mockGetSnapshot.mockReturnValue({
    context: { activityStream },
  });

  mockSubscribe.mockImplementation((cb: (state: unknown) => void) => {
    subscribers.add(cb);
    return () => {
      subscribers.delete(cb);
    };
  });

  return {
    getSnapshot: mockGetSnapshot,
    subscribe: mockSubscribe,
    /** Emit a new state to all subscribers (simulates live update) */
    emit(newItems: unknown[]) {
      for (const cb of subscribers) {
        cb({ context: { activityStream: newItems } });
      }
    },
  };
}

describe('useTaskActivity', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockInvoke.mockReset();
    mockGetStreamingSession.mockReset();
    mockSubscribe.mockReset();
    mockGetSnapshot.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // ── DB fetch (non-executing) ──────────────────────────────────────────

  it('returns empty items when sessionId is null', () => {
    const { result } = renderHook(() => useTaskActivity(null, false));

    expect(result.current.items).toEqual([]);
    expect(result.current.isLoading).toBe(false);
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('loads session and extracts activity_stream from messages', async () => {
    const activityItems = [
      { type: 'tool', id: 'tool_1', name: 'some-tool', status: 'completed', timestamp: 1000 },
      { type: 'tool', id: 'tool_2', name: 'another-tool', status: 'completed', timestamp: 2000 },
    ];
    const secondBatch = [{ type: 'text', id: 'text_1', content: 'Done', timestamp: 3000 }];

    const session = buildMockSession([
      {
        id: 'msg_1',
        role: 'assistant',
        content: 'Working...',
        createdAt: '2026-03-13T00:00:00Z',
        activityStream: JSON.stringify(activityItems),
      },
      {
        id: 'msg_2',
        role: 'user',
        content: 'Thanks',
        createdAt: '2026-03-13T00:01:00Z',
        // No activityStream — should be skipped
      },
      {
        id: 'msg_3',
        role: 'assistant',
        content: 'All done',
        createdAt: '2026-03-13T00:02:00Z',
        activityStream: JSON.stringify(secondBatch),
      },
    ]);

    mockInvoke.mockResolvedValue(session);

    const { result } = renderHook(() => useTaskActivity('sess_1', false));

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
      expect(result.current.items).toHaveLength(3);
    });

    expect(result.current.items[0]).toMatchObject({ id: 'tool_1' });
    expect(result.current.items[1]).toMatchObject({ id: 'tool_2' });
    expect(result.current.items[2]).toMatchObject({ id: 'text_1' });

    expect(mockInvoke).toHaveBeenCalledWith('load_session', { sessionId: 'sess_1' });
  });

  it('handles load_session failure gracefully', async () => {
    mockInvoke.mockRejectedValue(new Error('Session not found'));

    const { result } = renderHook(() => useTaskActivity('sess_fail', false));

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    expect(result.current.items).toEqual([]);
  });

  it('handles malformed activityStream JSON gracefully', async () => {
    const validItems = [
      { type: 'tool', id: 'tool_ok', name: 'some-tool', status: 'completed', timestamp: 1000 },
    ];

    const session = buildMockSession([
      {
        id: 'msg_bad',
        role: 'assistant',
        content: 'Oops',
        createdAt: '2026-03-13T00:00:00Z',
        activityStream: 'not-valid-json{{{',
      },
      {
        id: 'msg_good',
        role: 'assistant',
        content: 'OK',
        createdAt: '2026-03-13T00:01:00Z',
        activityStream: JSON.stringify(validItems),
      },
    ]);

    mockInvoke.mockResolvedValue(session);

    const { result } = renderHook(() => useTaskActivity('sess_malformed', false));

    await waitFor(() => {
      expect(result.current.isLoading).toBe(false);
    });

    // Malformed message skipped, valid message parsed
    expect(result.current.items).toHaveLength(1);
    expect(result.current.items[0]).toMatchObject({ id: 'tool_ok' });
  });

  // ── Live subscription (executing) ─────────────────────────────────────

  it('subscribes to live streaming session when isExecuting', async () => {
    const liveItems = [
      { type: 'tool', id: 'live_1', name: 'some-tool', status: 'running', timestamp: 1000 },
    ];
    const mockSession = buildMockStreamingSession(liveItems);
    mockGetStreamingSession.mockReturnValue(mockSession);

    const { result } = renderHook(() => useTaskActivity('sess_live', true));

    // Should get initial snapshot immediately
    await waitFor(() => {
      expect(result.current.items).toHaveLength(1);
    });
    expect(result.current.items[0]).toMatchObject({ id: 'live_1', status: 'running' });
    expect(mockSubscribe).toHaveBeenCalled();
    // Should NOT call DB invoke when live subscription is active
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('receives live updates via subscription', async () => {
    const initialItems = [
      { type: 'tool', id: 'live_1', name: 'some-tool', status: 'running', timestamp: 1000 },
    ];
    const mockSession = buildMockStreamingSession(initialItems);
    mockGetStreamingSession.mockReturnValue(mockSession);

    const { result } = renderHook(() => useTaskActivity('sess_updates', true));

    await waitFor(() => {
      expect(result.current.items).toHaveLength(1);
    });

    // Simulate a live update — tool completed + new tool started
    const updatedItems = [
      { type: 'tool', id: 'live_1', name: 'some-tool', status: 'complete', timestamp: 1000 },
      { type: 'tool', id: 'live_2', name: 'another-tool', status: 'running', timestamp: 2000 },
    ];

    act(() => {
      mockSession.emit(updatedItems);
    });

    // Subscription updates are rAF-coalesced; wait for the frame to flush
    await waitFor(() => {
      expect(result.current.items).toHaveLength(2);
    });
    expect(result.current.items[0]).toMatchObject({ id: 'live_1', status: 'complete' });
    expect(result.current.items[1]).toMatchObject({ id: 'live_2', status: 'running' });
  });

  it('retries if streaming session not immediately available', async () => {
    // First call returns null (session not ready), second returns mock
    const liveItems = [
      { type: 'tool', id: 'retry_1', name: 'some-tool', status: 'running', timestamp: 1000 },
    ];
    const mockSession = buildMockStreamingSession(liveItems);

    mockGetStreamingSession
      .mockReturnValueOnce(null)
      .mockReturnValueOnce(null)
      .mockReturnValue(mockSession);

    const { result } = renderHook(() => useTaskActivity('sess_retry', true));

    // Initially no items (session not found)
    expect(result.current.items).toEqual([]);

    // Advance past first retry (500ms)
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    // Still null on second attempt
    expect(mockGetStreamingSession).toHaveBeenCalledTimes(2);

    // Advance past second retry (500ms more)
    await act(async () => {
      vi.advanceTimersByTime(500);
    });

    // Third attempt finds the session
    await waitFor(() => {
      expect(result.current.items).toHaveLength(1);
    });
    expect(result.current.items[0]).toMatchObject({ id: 'retry_1' });
  });

  it('fetches from DB when execution ends', async () => {
    const liveItems = [
      { type: 'tool', id: 'live_1', name: 'some-tool', status: 'complete', timestamp: 1000 },
    ];
    const mockSession = buildMockStreamingSession(liveItems);
    mockGetStreamingSession.mockReturnValue(mockSession);

    const persistedSession = buildMockSession([
      {
        id: 'msg_1',
        role: 'assistant',
        content: 'Done',
        createdAt: '2026-03-13T00:00:00Z',
        activityStream: JSON.stringify([
          { type: 'tool', id: 'db_1', name: 'some-tool', status: 'complete', timestamp: 1000 },
          { type: 'text', id: 'db_2', content: 'Finished', timestamp: 2000 },
        ]),
      },
    ]);
    mockInvoke.mockResolvedValue(persistedSession);

    const { result, rerender } = renderHook(
      ({ sessionId, isExecuting }) => useTaskActivity(sessionId, isExecuting),
      { initialProps: { sessionId: 'sess_end' as string | null, isExecuting: true } },
    );

    // Live data while executing
    await waitFor(() => {
      expect(result.current.items).toHaveLength(1);
    });

    // Stop executing — should fetch from DB
    rerender({ sessionId: 'sess_end', isExecuting: false });

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('load_session', { sessionId: 'sess_end' });
      expect(result.current.items).toHaveLength(2);
    });
  });

  it('does NOT poll DB when not executing', async () => {
    const session = buildMockSession([
      {
        id: 'msg_1',
        role: 'assistant',
        content: 'Done',
        createdAt: '2026-03-13T00:00:00Z',
        activityStream: JSON.stringify([
          { type: 'text', id: 'text_1', content: 'Finished', timestamp: 1000 },
        ]),
      },
    ]);

    mockInvoke.mockResolvedValue(session);

    renderHook(() => useTaskActivity('sess_no_poll', false));

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalled();
    });

    const callCountAfterInit = mockInvoke.mock.calls.length;

    // Advance well past any interval — should NOT trigger additional calls
    await act(async () => {
      vi.advanceTimersByTime(10000);
    });

    expect(mockInvoke.mock.calls.length).toBe(callCountAfterInit);
  });

  it('cleans up subscription on unmount', async () => {
    const mockUnsubscribe = vi.fn();
    const liveItems = [
      { type: 'tool', id: 'live_1', name: 'some-tool', status: 'running', timestamp: 1000 },
    ];
    buildMockStreamingSession(liveItems);
    mockSubscribe.mockReturnValue(mockUnsubscribe);

    mockGetStreamingSession.mockReturnValue({
      getSnapshot: mockGetSnapshot,
      subscribe: mockSubscribe,
    });

    const { unmount } = renderHook(() => useTaskActivity('sess_cleanup', true));

    // Wait for subscription to be established
    await waitFor(() => {
      expect(mockSubscribe).toHaveBeenCalled();
    });

    unmount();

    expect(mockUnsubscribe).toHaveBeenCalled();
  });
});
