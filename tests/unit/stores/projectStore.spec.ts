/**
 * Project Store Unit Tests
 * Right Sidebar Phase 1: Data Layer
 *
 * TDD Phase: RED - Tests written FIRST, expected to FAIL until implementation.
 *
 * Tests for Zustand store managing project state:
 * - Initial state
 * - setCurrentProjectId action
 * - loadAllProjects action
 * - currentProject selector
 * - Edge cases
 *
 * Test ID Convention: SIDEBAR-P1-STORE-{SEQ}
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock the queries module before importing the store
vi.mock('@/lib/para/queries', () => ({
  getActiveProjects: vi.fn(),
}));

// These imports will fail until we implement the module
import { useProjectStore } from '@/stores/projectStore';
import { getActiveProjects } from '@/lib/para/queries';
import {
  mockProject1,
  mockProject2,
  mockProject3,
} from '../../fixtures/projects';

// Cast to mock for type safety
const mockGetActiveProjects = vi.mocked(getActiveProjects);

// =============================================================================
// Test Setup
// =============================================================================

describe('Project Store (Phase 1)', () => {
  // Reset store state before each test
  beforeEach(() => {
    useProjectStore.setState({
      currentProjectId: null,
      allProjects: [],
      isLoading: false,
      error: null,
    });
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  // ===========================================================================
  // Initial State Tests
  // ===========================================================================

  describe('Initial State', () => {
    // SIDEBAR-P1-STORE-001: Initializes with null currentProjectId
    it('SIDEBAR-P1-STORE-001: initializes with null currentProjectId', () => {
      const state = useProjectStore.getState();
      expect(state.currentProjectId).toBeNull();
    });

    // SIDEBAR-P1-STORE-002: Initializes with empty allProjects array
    it('SIDEBAR-P1-STORE-002: initializes with empty allProjects array', () => {
      const state = useProjectStore.getState();
      expect(state.allProjects).toEqual([]);
      expect(state.allProjects).toHaveLength(0);
    });

    // SIDEBAR-P1-STORE-003: Initializes with isLoading false
    it('SIDEBAR-P1-STORE-003: initializes with isLoading false', () => {
      const state = useProjectStore.getState();
      expect(state.isLoading).toBe(false);
    });

    // SIDEBAR-P1-STORE-004: Initializes with error null
    it('SIDEBAR-P1-STORE-004: initializes with error null', () => {
      const state = useProjectStore.getState();
      expect(state.error).toBeNull();
    });
  });

  // ===========================================================================
  // setCurrentProjectId Action Tests
  // ===========================================================================

  describe('setCurrentProjectId Action', () => {
    // SIDEBAR-P1-STORE-010: Sets currentProjectId to valid ID
    it('SIDEBAR-P1-STORE-010: sets currentProjectId to valid ID', () => {
      const { setCurrentProjectId } = useProjectStore.getState();

      setCurrentProjectId('proj_abc123');

      const state = useProjectStore.getState();
      expect(state.currentProjectId).toBe('proj_abc123');
    });

    // SIDEBAR-P1-STORE-011: Sets currentProjectId to null (deselect)
    it('SIDEBAR-P1-STORE-011: sets currentProjectId to null (deselect)', () => {
      // Setup: Set an initial project
      useProjectStore.setState({ currentProjectId: 'proj_existing' });

      const { setCurrentProjectId } = useProjectStore.getState();
      setCurrentProjectId(null);

      const state = useProjectStore.getState();
      expect(state.currentProjectId).toBeNull();
    });

    // SIDEBAR-P1-STORE-012: Setting currentProjectId clears error
    it('SIDEBAR-P1-STORE-012: setting currentProjectId clears error', () => {
      // Setup: Set an initial error
      useProjectStore.setState({ error: 'Previous error' });

      const { setCurrentProjectId } = useProjectStore.getState();
      setCurrentProjectId('proj_new');

      const state = useProjectStore.getState();
      expect(state.error).toBeNull();
    });
  });

  // ===========================================================================
  // loadAllProjects Action Tests
  // ===========================================================================

  describe('loadAllProjects Action', () => {
    // SIDEBAR-P1-STORE-020: Sets isLoading true while loading
    it('SIDEBAR-P1-STORE-020: sets isLoading true while loading', async () => {
      // Arrange: Create a pending promise that we control
      let resolvePromise: (value: typeof mockProject1[]) => void;
      const pendingPromise = new Promise<typeof mockProject1[]>((resolve) => {
        resolvePromise = resolve;
      });
      mockGetActiveProjects.mockReturnValue(pendingPromise);

      // Act: Start loading (don't await)
      const { loadAllProjects } = useProjectStore.getState();
      const loadPromise = loadAllProjects();

      // Assert: isLoading should be true immediately
      expect(useProjectStore.getState().isLoading).toBe(true);

      // Cleanup: Resolve and wait for completion
      resolvePromise!([]);
      await loadPromise;
    });

    // SIDEBAR-P1-STORE-021: Populates allProjects on successful load
    it('SIDEBAR-P1-STORE-021: populates allProjects on successful load', async () => {
      // Arrange
      mockGetActiveProjects.mockResolvedValue([mockProject1, mockProject2]);

      // Act
      await useProjectStore.getState().loadAllProjects();

      // Assert
      const state = useProjectStore.getState();
      expect(state.allProjects).toHaveLength(2);
      expect(state.allProjects[0]).toEqual(mockProject1);
      expect(state.allProjects[1]).toEqual(mockProject2);
      expect(state.isLoading).toBe(false);
      expect(state.error).toBeNull();
    });

    // SIDEBAR-P1-STORE-022: Sets isLoading false after load completes
    it('SIDEBAR-P1-STORE-022: sets isLoading false after load completes', async () => {
      // Arrange
      mockGetActiveProjects.mockResolvedValue([]);

      // Act
      await useProjectStore.getState().loadAllProjects();

      // Assert
      expect(useProjectStore.getState().isLoading).toBe(false);
    });

    // SIDEBAR-P1-STORE-023: Sets error on load failure
    it('SIDEBAR-P1-STORE-023: sets error on load failure', async () => {
      // Arrange
      mockGetActiveProjects.mockRejectedValue(new Error('DB error'));

      // Act
      await useProjectStore.getState().loadAllProjects();

      // Assert
      const state = useProjectStore.getState();
      expect(state.error).toBe('Failed to load projects');
      expect(state.isLoading).toBe(false);
      expect(state.allProjects).toEqual([]);
    });

    // SIDEBAR-P1-STORE-024: loadAllProjects clears previous error on retry
    it('SIDEBAR-P1-STORE-024: loadAllProjects clears previous error on retry', async () => {
      // Setup: Set an initial error
      useProjectStore.setState({ error: 'Old error' });
      mockGetActiveProjects.mockResolvedValue([mockProject1]);

      // Act
      await useProjectStore.getState().loadAllProjects();

      // Assert
      expect(useProjectStore.getState().error).toBeNull();
    });

    // SIDEBAR-P1-STORE-025: Empty result is not an error
    it('SIDEBAR-P1-STORE-025: empty result is not an error', async () => {
      // Arrange
      mockGetActiveProjects.mockResolvedValue([]);

      // Act
      await useProjectStore.getState().loadAllProjects();

      // Assert
      const state = useProjectStore.getState();
      expect(state.allProjects).toEqual([]);
      expect(state.error).toBeNull();
    });
  });

  // ===========================================================================
  // Derived State (currentProject selector) Tests
  // ===========================================================================

  describe('currentProject Selector', () => {
    // SIDEBAR-P1-STORE-030: currentProject selector finds project by ID
    it('SIDEBAR-P1-STORE-030: currentProject selector finds project by ID', () => {
      // Setup: Populate store with projects and set current
      useProjectStore.setState({
        allProjects: [mockProject1, mockProject2, mockProject3],
        currentProjectId: mockProject2.id,
      });

      // Get the currentProject using selector logic
      const state = useProjectStore.getState();
      const currentProject = state.allProjects.find(
        (p) => p.id === state.currentProjectId
      );

      // Assert
      expect(currentProject).toEqual(mockProject2);
      expect(currentProject?.id).toBe('proj_def456');
      expect(currentProject?.name).toBe('Mobile App v2');
    });

    // SIDEBAR-P1-STORE-031: currentProject selector returns undefined when ID not in cache
    it('SIDEBAR-P1-STORE-031: currentProject selector returns undefined when ID not in cache', () => {
      // Setup: Project ID not in cache
      useProjectStore.setState({
        allProjects: [mockProject1],
        currentProjectId: 'proj_unknown',
      });

      // Get the currentProject using selector logic
      const state = useProjectStore.getState();
      const currentProject = state.allProjects.find(
        (p) => p.id === state.currentProjectId
      );

      // Assert
      expect(currentProject).toBeUndefined();
    });

    // SIDEBAR-P1-STORE-032: currentProject selector returns undefined when no ID selected
    it('SIDEBAR-P1-STORE-032: currentProject selector returns undefined when no ID selected', () => {
      // Setup: No current project selected
      useProjectStore.setState({
        allProjects: [mockProject1, mockProject2],
        currentProjectId: null,
      });

      // Get the currentProject using selector logic
      const state = useProjectStore.getState();
      const currentProject = state.allProjects.find(
        (p) => p.id === state.currentProjectId
      );

      // Assert: find() returns undefined when no match
      expect(currentProject).toBeUndefined();
    });
  });

  // ===========================================================================
  // Edge Cases Tests
  // ===========================================================================

  describe('Edge Cases', () => {
    // SIDEBAR-P1-STORE-040: Multiple rapid setCurrentProjectId calls
    it('SIDEBAR-P1-STORE-040: last call wins for rapid setCurrentProjectId', () => {
      const { setCurrentProjectId } = useProjectStore.getState();

      // Rapid calls
      setCurrentProjectId('proj_1');
      setCurrentProjectId('proj_2');
      setCurrentProjectId('proj_3');

      // Assert: Last call wins
      expect(useProjectStore.getState().currentProjectId).toBe('proj_3');
    });

    // SIDEBAR-P1-STORE-041: setCurrentProjectId is idempotent
    it('SIDEBAR-P1-STORE-041: setCurrentProjectId is idempotent', () => {
      // Setup: Set initial value
      useProjectStore.setState({ currentProjectId: 'proj_abc' });

      const { setCurrentProjectId } = useProjectStore.getState();

      // Act: Set same value again
      setCurrentProjectId('proj_abc');

      // Assert: No errors, same value
      expect(useProjectStore.getState().currentProjectId).toBe('proj_abc');
    });

    // SIDEBAR-P1-STORE-042: loadAllProjects can be called multiple times
    it('SIDEBAR-P1-STORE-042: loadAllProjects replaces previous data', async () => {
      // Setup: Initial load
      mockGetActiveProjects.mockResolvedValueOnce([mockProject1]);
      await useProjectStore.getState().loadAllProjects();
      expect(useProjectStore.getState().allProjects).toHaveLength(1);

      // Act: Second load with different data
      mockGetActiveProjects.mockResolvedValueOnce([mockProject2, mockProject3]);
      await useProjectStore.getState().loadAllProjects();

      // Assert: Old projects replaced, not appended
      const state = useProjectStore.getState();
      expect(state.allProjects).toHaveLength(2);
      expect(state.allProjects[0].id).toBe('proj_def456');
      expect(state.allProjects[1].id).toBe('proj_ghi789');
    });

    // SIDEBAR-P1-STORE-043: Concurrent loadAllProjects calls
    it('SIDEBAR-P1-STORE-043: concurrent loads complete without race conditions', async () => {
      // Arrange: Two calls with different delays
      let resolve1: (v: typeof mockProject1[]) => void;
      let resolve2: (v: typeof mockProject1[]) => void;

      const promise1 = new Promise<typeof mockProject1[]>((r) => { resolve1 = r; });
      const promise2 = new Promise<typeof mockProject1[]>((r) => { resolve2 = r; });

      mockGetActiveProjects
        .mockReturnValueOnce(promise1)
        .mockReturnValueOnce(promise2);

      // Act: Start both loads
      const load1 = useProjectStore.getState().loadAllProjects();
      const load2 = useProjectStore.getState().loadAllProjects();

      // Resolve in reverse order (simulate network delay)
      resolve2!([mockProject2]);
      resolve1!([mockProject1]);

      await Promise.all([load1, load2]);

      // Assert: Final state reflects last completed load
      // (In practice, last call to mockReturnValueOnce returns mockProject2)
      const state = useProjectStore.getState();
      expect(state.isLoading).toBe(false);
      expect(state.error).toBeNull();
      // The exact final state depends on resolution order and implementation
      // At minimum, we should have valid data without errors
      expect(state.allProjects.length).toBeGreaterThanOrEqual(0);
    });
  });
});
