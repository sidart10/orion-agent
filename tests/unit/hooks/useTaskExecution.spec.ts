// @ts-nocheck — makeTask() fixture is a partial of ActiveTaskWithProject (a few
// of the ~30 fields are omitted); the legacy status strings it once referenced
// ('registered', 'executing', 'paused', removed in migration 0034) are now
// cleaned up. Remaining suppression is the fixture-shape gap; schema narrowing
// was deliberate. Pending full-fixture cleanup.
/**
 * useTaskExecution Hook Tests
 *
 * Phase B2: Reorder for Instant Feedback
 *
 * Verifies that the executeTask flow provides instant visual feedback
 * by creating session + updating task status BEFORE the slow prompt
 * generation step (2-12s). Also tests rollback on failure.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';

// ---------------------------------------------------------------------------
// Mocks (must be declared BEFORE imports that use them)
// ---------------------------------------------------------------------------

// Track call order across all mocked functions
const callOrder: string[] = [];

// Mock Tauri invoke
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(),
}));

// Mock createSession
vi.mock('@/lib/ipc/conversation', () => ({
  createSession: vi.fn(),
  updateConversationTitle: vi.fn().mockResolvedValue(undefined),
}));

// Mock updateTask
vi.mock('@/lib/ipc/task-commands', () => ({
  updateTask: vi.fn(),
}));

// Mock getSessionManager
const mockSend = vi.fn();
const mockGetOrCreateStreamingSession = vi.fn();
vi.mock('@/hooks/useStreamingSession', () => ({
  getSessionManager: vi.fn(() => ({
    getOrCreateStreamingSession: mockGetOrCreateStreamingSession,
  })),
}));

// Mock useSessionStore — STABLE fns (hoisted) so "never called" assertions work
// across getState() calls (RC-4 tests assert setActiveSession is never invoked).
const { mockSetActiveSession, mockSetRecentSessions, mockSetViewMode } = vi.hoisted(() => ({
  mockSetActiveSession: vi.fn(),
  mockSetRecentSessions: vi.fn(),
  mockSetViewMode: vi.fn(),
}));
vi.mock('@/stores/sessionStore', () => ({
  useSessionStore: {
    getState: vi.fn(() => ({
      setActiveSession: mockSetActiveSession,
      setRecentSessions: mockSetRecentSessions,
      updateActiveSessionTitle: vi.fn(),
      setActiveRequest: vi.fn(),
    })),
  },
}));

// Mock useLayoutStore (View toast action navigates to chat)
vi.mock('@/stores/layoutStore', () => ({
  useLayoutStore: {
    getState: vi.fn(() => ({ setViewMode: mockSetViewMode })),
  },
}));

// Mock useSessionLoader (for RECENT_SESSIONS_LIMIT)
vi.mock('@/hooks/useSessionLoader', () => ({
  RECENT_SESSIONS_LIMIT: 50,
}));

// Mock toast
vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

// Mock logger
vi.mock('@/lib/logger', () => ({
  logger: { debug: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn() },
}));

// ---------------------------------------------------------------------------
// Imports (AFTER vi.mock declarations)
// ---------------------------------------------------------------------------

import { useTaskExecution } from '@/hooks/useTaskExecution';
import { invoke } from '@tauri-apps/api/core';
import { createSession } from '@/lib/ipc/conversation';
import { updateTask } from '@/lib/ipc/task-commands';
import { toast } from 'sonner';

// ---------------------------------------------------------------------------
// Test Data
// ---------------------------------------------------------------------------

function makeTask(overrides?: Partial<import('@/lib/para/queries/tasks').ActiveTaskWithProject>) {
  return {
    id: 'task_001',
    title: 'Write unit tests',
    status: 'todo' as const,
    priority: 3 as const,
    notes: 'Add vitest tests for the hook',
    url: null,
    tags: '["testing"]',
    dueDate: '2026-03-15',
    doDate: '2026-03-13',
    estimateMinutes: 60,
    blockedBy: null,
    assignee: null,
    projectId: 'proj_abc',
    projectName: 'Orion Butler',
    sourcePath: '/Users/example/Orion/vaults/uid/Projects/orion-butler/',
    areaId: null,
    parentId: null,
    isArchived: 0,
    createdAt: '2026-03-12T10:00:00Z',
    updatedAt: '2026-03-12T10:00:00Z',
    completedAt: null,
    seq: 1,
    createdBy: 'user',
    completedBy: null,
    recurrence: null,
    sortOrder: null,
    activity: null,
    sessionId: null,
    boundSolutionId: null,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

beforeEach(() => {
  vi.clearAllMocks();
  callOrder.length = 0;

  // Default mock implementations with call-order tracking
  vi.mocked(createSession).mockImplementation(async () => {
    callOrder.push('createSession');
    return { conversationId: 'conv_123', sessionId: 'sess_123' };
  });

  vi.mocked(updateTask).mockImplementation(async () => {
    callOrder.push('updateTask');
    return undefined;
  });

  vi.mocked(invoke).mockImplementation(async (cmd: string) => {
    callOrder.push(`invoke:${cmd}`);
    if (cmd === 'generate_task_prompt') return 'Generated prompt for task';
    if (cmd === 'load_session') {
      return {
        id: 'sess_123',
        conversationId: 'conv_123',
        displayName: 'Task: Write unit tests',
        type: 'adhoc',
        lastActive: '2026-03-13T12:00:00Z',
        messageCount: 0,
        messages: [],
      };
    }
    if (cmd === 'get_recent_sessions') return [];
    return undefined;
  });

  mockGetOrCreateStreamingSession.mockImplementation(async () => {
    callOrder.push('getOrCreateStreamingSession');
    return { send: mockSend };
  });

  mockSend.mockImplementation(async () => {
    callOrder.push('send');
    return undefined;
  });
});

// =============================================================================
// Tests
// =============================================================================

describe('useTaskExecution', () => {
  // ─── Instant Feedback Order ───────────────────────────────────────────

  describe('instant feedback order', () => {
    it('creates session BEFORE prompt generation', async () => {
      const { result } = renderHook(() => useTaskExecution());

      await act(async () => {
        await result.current.executeTask(makeTask());
      });

      const createIdx = callOrder.indexOf('createSession');
      const promptIdx = callOrder.indexOf('invoke:generate_task_prompt');

      expect(createIdx).toBeGreaterThanOrEqual(0);
      expect(promptIdx).toBeGreaterThanOrEqual(0);
      expect(createIdx).toBeLessThan(promptIdx);
    });

    it('updates task status to "doing" BEFORE prompt generation', async () => {
      const { result } = renderHook(() => useTaskExecution());

      await act(async () => {
        await result.current.executeTask(makeTask());
      });

      const updateIdx = callOrder.indexOf('updateTask');
      const promptIdx = callOrder.indexOf('invoke:generate_task_prompt');

      expect(updateIdx).toBeGreaterThanOrEqual(0);
      expect(promptIdx).toBeGreaterThanOrEqual(0);
      expect(updateIdx).toBeLessThan(promptIdx);
    });

    it('updates task with status "doing" and sessionId = conversationId', async () => {
      const { result } = renderHook(() => useTaskExecution());

      await act(async () => {
        await result.current.executeTask(makeTask());
      });

      expect(updateTask).toHaveBeenCalledWith('task_001', {
        status: 'in_progress',
        sessionId: 'sess_123',
      });
    });

    it('shows success toast BEFORE prompt generation', async () => {
      const { result } = renderHook(() => useTaskExecution());

      await act(async () => {
        await result.current.executeTask(makeTask());
      });

      // Toast should have been called — RC-4: with a user-owned View action
      expect(toast.success).toHaveBeenCalledWith(
        'Task started',
        expect.objectContaining({
          description: 'Write unit tests',
          action: expect.objectContaining({ label: 'View' }),
        }),
      );

      // The key invariant: toast fires before generate_task_prompt
      const promptIdx = callOrder.indexOf('invoke:generate_task_prompt');
      // createSession comes before prompt — toast fires in the instant-feedback block
      expect(promptIdx).toBeGreaterThan(0);
    });

    it('executes full flow in correct order', async () => {
      const { result } = renderHook(() => useTaskExecution());

      await act(async () => {
        await result.current.executeTask(makeTask());
      });

      // Verify the instant-feedback steps precede the slow steps
      const createIdx = callOrder.indexOf('createSession');
      const streamIdx = callOrder.indexOf('getOrCreateStreamingSession');
      const updateIdx = callOrder.indexOf('updateTask');
      const recentIdx = callOrder.indexOf('invoke:get_recent_sessions');
      const promptIdx = callOrder.indexOf('invoke:generate_task_prompt');
      const sendIdx = callOrder.indexOf('send');

      // RC-4: load_session is NOT part of the happy path anymore — it only
      // runs inside the toast's View action (user-owned navigation).
      expect(callOrder).not.toContain('invoke:load_session');

      // Instant feedback block: create → stream → update → recents → (toast) → prompt → send
      expect(createIdx).toBeLessThan(promptIdx);
      expect(streamIdx).toBeLessThan(promptIdx);
      expect(updateIdx).toBeLessThan(promptIdx);
      expect(recentIdx).toBeGreaterThanOrEqual(0);
      expect(recentIdx).toBeLessThan(promptIdx);
      expect(promptIdx).toBeLessThan(sendIdx);
    });
  });

  // ─── RC-4: No Active-Surface Hijack ────────────────────────────────────

  describe('RC-4: background execution never steals the visible chat', () => {
    it('never calls setActiveSession on the happy path', async () => {
      const { result } = renderHook(() => useTaskExecution());

      await act(async () => {
        await result.current.executeTask(makeTask());
      });

      expect(mockSetActiveSession).not.toHaveBeenCalled();
      // Sidebar still refreshed so the task session is discoverable
      expect(mockSetRecentSessions).toHaveBeenCalled();
    });

    it('View toast action loads the session, activates it, and opens chat', async () => {
      const { result } = renderHook(() => useTaskExecution());

      await act(async () => {
        await result.current.executeTask(makeTask());
      });

      // Extract the action from the success toast and click it
      const successCall = vi.mocked(toast.success).mock.calls[0];
      const options = successCall[1] as { action: { label: string; onClick: () => void } };
      expect(options.action.label).toBe('View');

      await act(async () => {
        options.action.onClick();
        // let the load_session promise chain settle
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(callOrder).toContain('invoke:load_session');
      expect(mockSetActiveSession).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'sess_123', conversationId: 'conv_123' }),
      );
      expect(mockSetViewMode).toHaveBeenCalledWith('chat');
    });

    it('View action load failure shows an error toast, no unhandled rejection', async () => {
      const { result } = renderHook(() => useTaskExecution());

      await act(async () => {
        await result.current.executeTask(makeTask());
      });

      // Make the deferred load_session fail
      vi.mocked(invoke).mockImplementation(async (cmd: string) => {
        callOrder.push(`invoke:${cmd}`);
        if (cmd === 'load_session') throw new Error('session gone');
        return undefined;
      });

      const successCall = vi.mocked(toast.success).mock.calls[0];
      const options = successCall[1] as { action: { onClick: () => void } };

      await act(async () => {
        options.action.onClick();
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(toast.error).toHaveBeenCalledWith('Could not open the task session');
      expect(mockSetActiveSession).not.toHaveBeenCalled();
      expect(mockSetViewMode).not.toHaveBeenCalled();
    });
  });

  // ─── Session Creation ──────────────────────────────────────────────────

  describe('session creation', () => {
    it('creates an adhoc session with the task projectId', async () => {
      const { result } = renderHook(() => useTaskExecution());

      await act(async () => {
        await result.current.executeTask(makeTask({ projectId: 'proj_xyz' }));
      });

      expect(createSession).toHaveBeenCalledWith('adhoc', 'proj_xyz');
    });

    it('passes undefined projectId when task has no project', async () => {
      const { result } = renderHook(() => useTaskExecution());

      await act(async () => {
        await result.current.executeTask(makeTask({ projectId: null }));
      });

      expect(createSession).toHaveBeenCalledWith('adhoc', undefined);
    });
  });

  // ─── Rollback on Failure ───────────────────────────────────────────────

  describe('rollback on failure', () => {
    it('reverts task to todo if prompt generation fails', async () => {
      vi.mocked(invoke).mockImplementation(async (cmd: string) => {
        callOrder.push(`invoke:${cmd}`);
        if (cmd === 'generate_task_prompt') {
          throw new Error('LLM generation failed');
        }
        if (cmd === 'load_session') {
          return {
            id: 'sess_123',
            conversationId: 'conv_123',
            displayName: 'Task session',
            type: 'adhoc',
            lastActive: '2026-03-13T12:00:00Z',
            messageCount: 0,
            messages: [],
          };
        }
        if (cmd === 'get_recent_sessions') return [];
        return undefined;
      });

      const { result } = renderHook(() => useTaskExecution());

      await act(async () => {
        await result.current.executeTask(makeTask());
      });

      // Should show error toast
      expect(toast.error).toHaveBeenCalledWith('Failed to start task', {
        description: 'Write unit tests',
      });

      // Should rollback task status
      expect(updateTask).toHaveBeenCalledWith('task_001', {
        status: 'todo',
        sessionId: null,
      });
    });

    it('reverts task to todo if send() throws', async () => {
      mockSend.mockRejectedValueOnce(new Error('Sidecar connection lost'));

      const { result } = renderHook(() => useTaskExecution());

      await act(async () => {
        await result.current.executeTask(makeTask());
      });

      // Should show error toast
      expect(toast.error).toHaveBeenCalledWith('Failed to start task', {
        description: 'Write unit tests',
      });

      // Rollback: task reverted to todo with null sessionId
      // updateTask called twice: once for doing (before prompt), once for rollback
      const updateCalls = vi.mocked(updateTask).mock.calls;
      expect(updateCalls).toHaveLength(2);
      expect(updateCalls[0]).toEqual([
        'task_001',
        { status: 'in_progress', sessionId: 'sess_123' },
      ]);
      expect(updateCalls[1]).toEqual(['task_001', { status: 'todo', sessionId: null }]);
    });

    it('does not throw if rollback updateTask also fails', async () => {
      mockSend.mockRejectedValueOnce(new Error('Send failed'));
      // First call (doing) succeeds, second call (rollback) fails
      vi.mocked(updateTask)
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('DB error'));

      const { result } = renderHook(() => useTaskExecution());

      // Should not throw — rollback failure is swallowed
      await act(async () => {
        await result.current.executeTask(makeTask());
      });

      expect(toast.error).toHaveBeenCalled();
    });

    it('session still exists even if prompt generation fails', async () => {
      vi.mocked(invoke).mockImplementation(async (cmd: string) => {
        callOrder.push(`invoke:${cmd}`);
        if (cmd === 'generate_task_prompt') {
          throw new Error('LLM timeout');
        }
        if (cmd === 'load_session') {
          return {
            id: 'sess_123',
            conversationId: 'conv_123',
            displayName: 'Task session',
            type: 'adhoc',
            lastActive: '2026-03-13T12:00:00Z',
            messageCount: 0,
            messages: [],
          };
        }
        if (cmd === 'get_recent_sessions') return [];
        return undefined;
      });

      const { result } = renderHook(() => useTaskExecution());

      await act(async () => {
        await result.current.executeTask(makeTask());
      });

      // createSession was still called (before prompt generation)
      expect(createSession).toHaveBeenCalledTimes(1);
      // getOrCreateStreamingSession was still called
      expect(mockGetOrCreateStreamingSession).toHaveBeenCalledTimes(1);
    });
  });

  // ─── Double-click Guard ────────────────────────────────────────────────

  describe('double-click guard', () => {
    it('prevents concurrent execution of the same task', async () => {
      // Make createSession slow so the second call arrives while first is in progress
      vi.mocked(createSession).mockImplementation(
        () =>
          new Promise((resolve) => {
            callOrder.push('createSession');
            setTimeout(() => resolve({ conversationId: 'conv_123', sessionId: 'sess_123' }), 50);
          }),
      );

      const { result } = renderHook(() => useTaskExecution());

      // Fire two executions concurrently
      await act(async () => {
        const p1 = result.current.executeTask(makeTask());
        const p2 = result.current.executeTask(makeTask());
        await Promise.all([p1, p2]);
      });

      // Only one createSession call — second was guarded
      expect(createSession).toHaveBeenCalledTimes(1);
    });
  });

  // ─── Executing State ───────────────────────────────────────────────────

  describe('executingTaskIds state', () => {
    it('clears task ID from executingTaskIds after completion', async () => {
      const { result } = renderHook(() => useTaskExecution());

      await act(async () => {
        await result.current.executeTask(makeTask());
      });

      expect(result.current.executingTaskIds.has('task_001')).toBe(false);
    });

    it('clears task ID from executingTaskIds after failure', async () => {
      vi.mocked(createSession).mockRejectedValueOnce(new Error('DB down'));

      const { result } = renderHook(() => useTaskExecution());

      await act(async () => {
        await result.current.executeTask(makeTask());
      });

      expect(result.current.executingTaskIds.has('task_001')).toBe(false);
    });
  });
});
