/**
 * useProjectContext Reactivity Tests
 *
 * TDD RED Phase: Tests for P0 sidebar reactivity fix
 * These tests verify that useProjectContext listens for para-entity-synced
 * events and refreshes the project list when projects are synced.
 *
 * Test IDs: P0-TEST-003, P0-TEST-004, P0-TEST-005, P0-TEST-006
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, waitFor, act, cleanup } from '@testing-library/react';
import { useProjectContext } from '@/hooks/useProjectContext';
import { useSessionStore } from '@/stores/sessionStore';
import { useProjectStore } from '@/stores/projectStore';
import {
  mockProject1,
  mockProject2,
  mockProject3,
} from '../../fixtures/projects';

// =============================================================================
// Mocks
// =============================================================================

vi.mock('@/lib/para/queries', () => ({
  getActiveProjects: vi.fn(),
  getProjectById: vi.fn(),
}));

import { getActiveProjects, getProjectById } from '@/lib/para/queries';

// =============================================================================
// Setup / Teardown
// =============================================================================

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ shouldAdvanceTime: true });

  // Reset project store
  useProjectStore.setState({
    currentProjectId: null,
    allProjects: [],
    isLoading: false,
    error: null,
  });

  // Reset session store
  useSessionStore.setState({
    activeSession: null,
    isLoadingSession: false,
    sessionError: null,
    recentSessions: [],
    isLoadingRecent: false,
    activeRequests: new Map(),
  });

  // Default mock implementations
  vi.mocked(getActiveProjects).mockResolvedValue([mockProject1, mockProject2, mockProject3]);
  vi.mocked(getProjectById).mockResolvedValue(mockProject1);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// =============================================================================
// Helper: Dispatch para-entity-synced event
// =============================================================================

function dispatchParaEntitySynced(detail: {
  entityType: string;
  path: string;
  entityName?: string;
}) {
  const event = new CustomEvent('para-entity-synced', { detail });
  window.dispatchEvent(event);
}

// =============================================================================
// Test Suite: Event-based Refresh
// =============================================================================

describe('useProjectContext Reactivity', () => {
  // ===========================================================================
  // P0-TEST-003: Refresh on para-entity-synced event
  // ===========================================================================
  describe('P0-TEST-003: Refresh on para-entity-synced event', () => {
    it('should call loadAllProjects when para-entity-synced fires for projects', async () => {
      renderHook(() => useProjectContext());

      // Wait for initial load
      await waitFor(() => {
        expect(getActiveProjects).toHaveBeenCalledTimes(1);
      });

      // Clear mock to track new calls
      vi.mocked(getActiveProjects).mockClear();

      // Dispatch para-entity-synced event for a project
      act(() => {
        dispatchParaEntitySynced({
          entityType: 'project',
          path: '/Users/test/Orion/Projects/new-project/_meta.yaml',
          entityName: 'New Project',
        });
      });

      // FAILING ASSERTION: loadAllProjects should be called again
      // This will fail because the feature doesn't exist yet
      await waitFor(() => {
        expect(getActiveProjects).toHaveBeenCalled();
      });
    });

    it('should update allProjects in store after project sync event', async () => {
      // Initial load returns 3 projects
      vi.mocked(getActiveProjects).mockResolvedValueOnce([mockProject1, mockProject2, mockProject3]);

      renderHook(() => useProjectContext());

      await waitFor(() => {
        const state = useProjectStore.getState();
        expect(state.allProjects).toHaveLength(3);
      });

      // After sync, return 4 projects (one was added)
      const newProject = {
        ...mockProject1,
        id: 'proj_new',
        name: 'Newly Created Project',
        path: '/Users/test/Orion/Projects/newly-created/_meta.yaml',
      };
      vi.mocked(getActiveProjects).mockResolvedValueOnce([
        mockProject1,
        mockProject2,
        mockProject3,
        newProject,
      ]);

      // Dispatch sync event
      act(() => {
        dispatchParaEntitySynced({
          entityType: 'project',
          path: '/Users/test/Orion/Projects/newly-created/_meta.yaml',
          entityName: 'Newly Created Project',
        });
      });

      // FAILING ASSERTION: Store should have 4 projects after refresh
      await waitFor(() => {
        const state = useProjectStore.getState();
        expect(state.allProjects).toHaveLength(4);
        expect(state.allProjects.some((p) => p.name === 'Newly Created Project')).toBe(true);
      });
    });

    it('should refresh when project is updated (not just created)', async () => {
      renderHook(() => useProjectContext());

      await waitFor(() => {
        expect(getActiveProjects).toHaveBeenCalledTimes(1);
      });

      vi.mocked(getActiveProjects).mockClear();

      // Dispatch sync event for existing project (update case)
      act(() => {
        dispatchParaEntitySynced({
          entityType: 'project',
          path: mockProject1.path,
          entityName: 'Updated Project Name',
        });
      });

      // FAILING ASSERTION: Should still refresh for updates
      await waitFor(() => {
        expect(getActiveProjects).toHaveBeenCalled();
      });
    });
  });

  // ===========================================================================
  // P0-TEST-004: Ignore non-project entity types
  // ===========================================================================
  describe('P0-TEST-004: Ignore non-project entity types', () => {
    it('should not refresh for area entity syncs', async () => {
      renderHook(() => useProjectContext());

      await waitFor(() => {
        expect(getActiveProjects).toHaveBeenCalledTimes(1);
      });

      vi.mocked(getActiveProjects).mockClear();

      // Dispatch sync event for an AREA (not project)
      act(() => {
        dispatchParaEntitySynced({
          entityType: 'area',
          path: '/Users/test/Orion/Areas/health/_meta.yaml',
          entityName: 'Health',
        });
      });

      // Give time for any potential refresh
      await act(async () => {
        vi.advanceTimersByTime(500);
      });

      // FAILING ASSERTION: Should NOT call getActiveProjects for area
      // This test is expected to PASS once implemented (no refresh for areas)
      // But currently might fail if implementation incorrectly refreshes on all events
      expect(getActiveProjects).not.toHaveBeenCalled();
    });

    it('should not refresh for resource entity syncs', async () => {
      renderHook(() => useProjectContext());

      await waitFor(() => {
        expect(getActiveProjects).toHaveBeenCalledTimes(1);
      });

      vi.mocked(getActiveProjects).mockClear();

      // Dispatch sync event for a RESOURCE (not project)
      act(() => {
        dispatchParaEntitySynced({
          entityType: 'resource',
          path: '/Users/test/Orion/Resources/templates/_meta.yaml',
          entityName: 'Templates',
        });
      });

      await act(async () => {
        vi.advanceTimersByTime(500);
      });

      // Should NOT call getActiveProjects for resource
      expect(getActiveProjects).not.toHaveBeenCalled();
    });

    it('should not refresh for inbox entity syncs', async () => {
      renderHook(() => useProjectContext());

      await waitFor(() => {
        expect(getActiveProjects).toHaveBeenCalledTimes(1);
      });

      vi.mocked(getActiveProjects).mockClear();

      // Dispatch sync event for INBOX (not project)
      act(() => {
        dispatchParaEntitySynced({
          entityType: 'inbox',
          path: '/Users/test/Orion/Inbox/note.yaml',
          entityName: 'Quick Note',
        });
      });

      await act(async () => {
        vi.advanceTimersByTime(500);
      });

      // Should NOT call getActiveProjects for inbox
      expect(getActiveProjects).not.toHaveBeenCalled();
    });
  });

  // ===========================================================================
  // P0-TEST-005: Debounce rapid events
  // ===========================================================================
  describe('P0-TEST-005: Debounce rapid events', () => {
    it('should debounce rapid para-entity-synced events', async () => {
      renderHook(() => useProjectContext());

      await waitFor(() => {
        expect(getActiveProjects).toHaveBeenCalledTimes(1);
      });

      vi.mocked(getActiveProjects).mockClear();

      // Fire multiple events rapidly (simulating batch sync)
      act(() => {
        dispatchParaEntitySynced({
          entityType: 'project',
          path: '/Users/test/Orion/Projects/project1/_meta.yaml',
          entityName: 'Project 1',
        });
        dispatchParaEntitySynced({
          entityType: 'project',
          path: '/Users/test/Orion/Projects/project2/_meta.yaml',
          entityName: 'Project 2',
        });
        dispatchParaEntitySynced({
          entityType: 'project',
          path: '/Users/test/Orion/Projects/project3/_meta.yaml',
          entityName: 'Project 3',
        });
      });

      // Advance timers to trigger debounced refresh
      await act(async () => {
        vi.advanceTimersByTime(500); // debounce delay
      });

      // FAILING ASSERTION: Should only call loadAllProjects ONCE despite 3 events
      // This will fail because debouncing isn't implemented yet
      expect(getActiveProjects).toHaveBeenCalledTimes(1);
    });

    it('should reset debounce timer on new events within window', async () => {
      renderHook(() => useProjectContext());

      await waitFor(() => {
        expect(getActiveProjects).toHaveBeenCalledTimes(1);
      });

      vi.mocked(getActiveProjects).mockClear();

      // First event
      act(() => {
        dispatchParaEntitySynced({
          entityType: 'project',
          path: '/Users/test/Orion/Projects/project1/_meta.yaml',
          entityName: 'Project 1',
        });
      });

      // Wait partial debounce time
      await act(async () => {
        vi.advanceTimersByTime(200);
      });

      // Second event (should reset timer)
      act(() => {
        dispatchParaEntitySynced({
          entityType: 'project',
          path: '/Users/test/Orion/Projects/project2/_meta.yaml',
          entityName: 'Project 2',
        });
      });

      // Wait partial debounce time again
      await act(async () => {
        vi.advanceTimersByTime(200);
      });

      // Should NOT have refreshed yet (debounce reset)
      expect(getActiveProjects).not.toHaveBeenCalled();

      // Wait remaining debounce time
      await act(async () => {
        vi.advanceTimersByTime(500);
      });

      // NOW should have refreshed
      expect(getActiveProjects).toHaveBeenCalledTimes(1);
    });
  });

  // ===========================================================================
  // P0-TEST-006: Cleanup on unmount
  // ===========================================================================
  describe('P0-TEST-006: Cleanup on unmount', () => {
    it('should remove event listener on unmount', async () => {
      const removeEventListenerSpy = vi.spyOn(window, 'removeEventListener');

      const { unmount } = renderHook(() => useProjectContext());

      await waitFor(() => {
        expect(getActiveProjects).toHaveBeenCalled();
      });

      // Unmount the hook
      unmount();

      // FAILING ASSERTION: Should remove the para-entity-synced listener
      // This will fail because the feature doesn't exist yet
      expect(removeEventListenerSpy).toHaveBeenCalledWith(
        'para-entity-synced',
        expect.any(Function)
      );

      removeEventListenerSpy.mockRestore();
    });

    it('should not refresh after unmount when event fires', async () => {
      const { unmount } = renderHook(() => useProjectContext());

      await waitFor(() => {
        expect(getActiveProjects).toHaveBeenCalledTimes(1);
      });

      vi.mocked(getActiveProjects).mockClear();

      // Unmount the hook
      unmount();

      // Dispatch event after unmount
      act(() => {
        dispatchParaEntitySynced({
          entityType: 'project',
          path: '/Users/test/Orion/Projects/late-project/_meta.yaml',
          entityName: 'Late Project',
        });
      });

      await act(async () => {
        vi.advanceTimersByTime(500);
      });

      // Should NOT have refreshed (listener removed)
      expect(getActiveProjects).not.toHaveBeenCalled();
    });

    it('should clear debounce timer on unmount', async () => {
      const clearTimeoutSpy = vi.spyOn(global, 'clearTimeout');

      const { unmount } = renderHook(() => useProjectContext());

      await waitFor(() => {
        expect(getActiveProjects).toHaveBeenCalledTimes(1);
      });

      vi.mocked(getActiveProjects).mockClear();

      // Dispatch event to start debounce timer
      act(() => {
        dispatchParaEntitySynced({
          entityType: 'project',
          path: '/Users/test/Orion/Projects/timer-test/_meta.yaml',
          entityName: 'Timer Test',
        });
      });

      // Unmount before debounce completes
      unmount();

      // FAILING ASSERTION: Should clear the debounce timer
      // (Implementation detail - clearTimeout should be called)
      // This test validates proper cleanup of timers
      expect(clearTimeoutSpy).toHaveBeenCalled();

      // Advance time past debounce window
      await act(async () => {
        vi.advanceTimersByTime(1000);
      });

      // Should NOT have refreshed
      expect(getActiveProjects).not.toHaveBeenCalled();

      clearTimeoutSpy.mockRestore();
    });
  });
});
