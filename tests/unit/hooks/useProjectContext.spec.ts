/**
 * useProjectContext Hook Unit Tests
 * Right Sidebar Phase 2: Hooks
 *
 * Test ID Convention: SIDEBAR-P2-CTX-{SEQ}
 *
 * Tests the hook that loads all projects for the dropdown
 * and refreshes on PARA sync events.
 *
 * NOTE: Session-to-project sync was removed — left sidebar navigation
 * (projectStore.currentProjectId) and right sidebar session assignment
 * (activeSession.projectId) are fully independent.
 */

import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useProjectContext } from '@/hooks/useProjectContext';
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

import { getActiveProjects } from '@/lib/para/queries';

// =============================================================================
// Setup / Teardown
// =============================================================================

beforeEach(() => {
  vi.clearAllMocks();

  // Reset project store
  useProjectStore.setState({
    currentProjectId: null,
    allProjects: [],
    isLoading: false,
    error: null,
  });

  // Default mock implementations
  vi.mocked(getActiveProjects).mockResolvedValue([mockProject1, mockProject2, mockProject3]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

// =============================================================================
// Test Suite
// =============================================================================

describe('useProjectContext Hook', () => {
  describe('All Projects List Loading', () => {
    // SIDEBAR-P2-CTX-013
    it('SIDEBAR-P2-CTX-013: Should load all projects for dropdown on mount', async () => {
      renderHook(() => useProjectContext());

      await waitFor(() => {
        expect(getActiveProjects).toHaveBeenCalled();
      });

      await waitFor(() => {
        const state = useProjectStore.getState();
        expect(state.allProjects).toHaveLength(3);
        expect(state.allProjects).toContainEqual(mockProject1);
      });
    });

    // SIDEBAR-P2-CTX-016
    it('SIDEBAR-P2-CTX-016: Should work with empty allProjects list', async () => {
      vi.mocked(getActiveProjects).mockResolvedValue([]);

      renderHook(() => useProjectContext());

      await waitFor(() => {
        const state = useProjectStore.getState();
        expect(state.allProjects).toEqual([]);
        expect(state.error).toBeNull();
      });
    });
  });

  describe('Return Values', () => {
    it('should return isLoading and error from project store', async () => {
      const { result } = renderHook(() => useProjectContext());

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
        expect(result.current.error).toBeNull();
      });
    });

    it('should reflect loading state during project fetch', async () => {
      // Make getActiveProjects slow
      vi.mocked(getActiveProjects).mockImplementation(
        () => new Promise((resolve) => setTimeout(() => resolve([mockProject1]), 200))
      );

      const { result } = renderHook(() => useProjectContext());

      // Eventually resolves
      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });
    });
  });

  describe('No Session-to-Store Sync', () => {
    it('should NOT sync activeSession.projectId to projectStore.currentProjectId', async () => {
      // This test documents the intentional decoupling:
      // The hook no longer writes session project state to the project store.
      // Left sidebar (projectStore.currentProjectId) and right sidebar
      // (activeSession.projectId) are fully independent.

      renderHook(() => useProjectContext());

      await waitFor(() => {
        expect(getActiveProjects).toHaveBeenCalled();
      });

      // currentProjectId should remain null — no sync from session
      const state = useProjectStore.getState();
      expect(state.currentProjectId).toBeNull();
    });
  });
});
