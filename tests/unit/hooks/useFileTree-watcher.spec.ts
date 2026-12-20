/**
 * useFileTree Watcher Tests - RED PHASE (TDD)
 * Right Sidebar Phase 2: FileTree Watcher Feature
 *
 * Test ID Convention: SIDEBAR-P2-WATCH-{SEQ}
 *
 * These tests are for the filesystem watcher feature that will:
 * - Watch for file changes in the project directory
 * - Auto-reload the tree when files are created/deleted/renamed
 * - Debounce rapid file events
 * - Clean up watchers on unmount and path change
 *
 * RED PHASE: All tests should FAIL because the watch() feature doesn't exist yet.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';

// =============================================================================
// Mocks - Must be defined before imports
// =============================================================================

// Mock watcher cleanup function
const mockUnwatch = vi.fn().mockResolvedValue(undefined);

// Mock watch function - returns an async unwatch function
const mockWatch = vi.fn().mockResolvedValue(mockUnwatch);

// Mock readDir function
const mockReadDir = vi.fn();

// Mock exists function
const mockExists = vi.fn();

vi.mock('@tauri-apps/plugin-fs', () => ({
  readDir: (...args: unknown[]) => mockReadDir(...args),
  exists: (...args: unknown[]) => mockExists(...args),
  watch: (...args: unknown[]) => mockWatch(...args),
}));

vi.mock('@tauri-apps/api/path', () => ({
  BaseDirectory: {
    Home: 1,
  },
}));

// Mock path service -- must include isPathServiceReady (watcher guard)
vi.mock('@/lib/path-service', () => ({
  getHomeDir: vi.fn().mockReturnValue('/Users/test'),
  isPathServiceReady: vi.fn().mockReturnValue(true),
}));

// Mock project path helper
vi.mock('@/lib/para/project-path', () => ({
  isAbsoluteProjectPath: vi.fn().mockReturnValue(false),
}));

// Mock logger
vi.mock('@/lib/logger', () => ({
  logger: {
    warn: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
  },
}));

// Import hook after mock setup
import { useFileTree } from '@/hooks/useFileTree';
import { logger } from '@/lib/logger';
import { mockRootEntries, mockSrcChildren, TEST_PATHS } from '../../fixtures/fileTree';

// =============================================================================
// Setup / Teardown
// =============================================================================

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});

  // Default mock implementations
  mockExists.mockResolvedValue(true);
  mockReadDir.mockResolvedValue(mockRootEntries);
  mockWatch.mockResolvedValue(mockUnwatch);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// =============================================================================
// Test Suite: Watcher Setup
// =============================================================================

describe('useFileTree Watcher', () => {
  describe('Watcher Setup on Mount', () => {
    // SIDEBAR-P2-WATCH-001 (P1-TEST-001)
    it('SIDEBAR-P2-WATCH-001: Should setup watcher when projectPath provided', async () => {
      const projectPath = TEST_PATHS.validProject;

      renderHook(() => useFileTree(projectPath));

      // Wait for initial load and watcher setup
      await waitFor(() => {
        expect(mockWatch).toHaveBeenCalled();
      });

      // Verify watch was called with the correct path
      expect(mockWatch).toHaveBeenCalledWith(
        expect.stringContaining(projectPath),
        expect.any(Function),
        expect.objectContaining({ recursive: true })
      );
    });

    // SIDEBAR-P2-WATCH-002 (P1-TEST-002)
    it('SIDEBAR-P2-WATCH-002: Should not setup watcher when projectPath is null', async () => {
      renderHook(() => useFileTree(null));

      // Give time for any async operations
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });

      expect(mockWatch).not.toHaveBeenCalled();
    });

    // SIDEBAR-P2-WATCH-003 (Additional)
    it('SIDEBAR-P2-WATCH-003: Should not setup watcher when projectPath is empty string', async () => {
      renderHook(() => useFileTree(''));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });

      expect(mockWatch).not.toHaveBeenCalled();
    });
  });

  // =============================================================================
  // Test Suite: Watcher Cleanup
  // =============================================================================

  describe('Watcher Cleanup', () => {
    // SIDEBAR-P2-WATCH-004 (P1-TEST-003)
    it('SIDEBAR-P2-WATCH-004: Should call unwatch on unmount', async () => {
      const projectPath = TEST_PATHS.validProject;

      const { unmount } = renderHook(() => useFileTree(projectPath));

      // Wait for watcher to be setup
      await waitFor(() => {
        expect(mockWatch).toHaveBeenCalled();
      });

      // Unmount the hook
      unmount();

      // Unwatch should be called
      await waitFor(() => {
        expect(mockUnwatch).toHaveBeenCalled();
      });
    });

    // SIDEBAR-P2-WATCH-005 (P1-TEST-008)
    it('SIDEBAR-P2-WATCH-005: Should cleanup watcher when projectPath changes', async () => {
      const { rerender } = renderHook(
        ({ path }) => useFileTree(path),
        { initialProps: { path: 'project-A' } }
      );

      // Wait for first watcher to be setup
      await waitFor(() => {
        expect(mockWatch).toHaveBeenCalledWith(
          expect.stringContaining('project-A'),
          expect.any(Function),
          expect.any(Object)
        );
      });

      // Clear mocks and change path
      mockWatch.mockClear();
      mockUnwatch.mockClear();

      rerender({ path: 'project-B' });

      // Old watcher should be cleaned up
      await waitFor(() => {
        expect(mockUnwatch).toHaveBeenCalled();
      });

      // New watcher should be setup
      await waitFor(() => {
        expect(mockWatch).toHaveBeenCalledWith(
          expect.stringContaining('project-B'),
          expect.any(Function),
          expect.any(Object)
        );
      });
    });

    // SIDEBAR-P2-WATCH-006
    it('SIDEBAR-P2-WATCH-006: Should cleanup watcher when projectPath changes to null', async () => {
      const { rerender } = renderHook(
        ({ path }) => useFileTree(path),
        { initialProps: { path: TEST_PATHS.validProject as string | null } }
      );

      // Wait for watcher setup
      await waitFor(() => {
        expect(mockWatch).toHaveBeenCalled();
      });

      mockUnwatch.mockClear();

      // Change to null
      rerender({ path: null });

      // Watcher should be cleaned up
      await waitFor(() => {
        expect(mockUnwatch).toHaveBeenCalled();
      });
    });
  });

  // =============================================================================
  // Test Suite: File Event Handling
  // =============================================================================

  describe('File Event Handling', () => {
    // SIDEBAR-P2-WATCH-007 (P1-TEST-004)
    it('SIDEBAR-P2-WATCH-007: Should reload entries when watcher fires event', async () => {
      const projectPath = TEST_PATHS.validProject;
      let watchCallback: ((event: { type: string; paths: string[] }) => void) | null = null;

      // Capture the watch callback
      mockWatch.mockImplementation((_path, callback, _options) => {
        watchCallback = callback;
        return Promise.resolve(mockUnwatch);
      });

      const { result } = renderHook(() => useFileTree(projectPath));

      // Wait for initial load
      await waitFor(() => {
        expect(result.current.entries.length).toBeGreaterThan(0);
      });

      // Verify watch callback was captured
      expect(watchCallback).not.toBeNull();

      // Record initial readDir calls
      const initialCallCount = mockReadDir.mock.calls.length;

      // Simulate file system event
      act(() => {
        watchCallback!({ type: 'create', paths: [`${projectPath}/newfile.ts`] });
      });

      // Advance timers past debounce
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });

      // readDir should have been called again to reload
      await waitFor(() => {
        expect(mockReadDir.mock.calls.length).toBeGreaterThan(initialCallCount);
      });
    });

    // SIDEBAR-P2-WATCH-008 (P1-TEST-005)
    it('SIDEBAR-P2-WATCH-008: Should debounce rapid file change events', async () => {
      const projectPath = TEST_PATHS.validProject;
      let watchCallback: ((event: { type: string; paths: string[] }) => void) | null = null;

      mockWatch.mockImplementation((_path, callback, _options) => {
        watchCallback = callback;
        return Promise.resolve(mockUnwatch);
      });

      const { result } = renderHook(() => useFileTree(projectPath));

      // Wait for initial load
      await waitFor(() => {
        expect(result.current.entries.length).toBeGreaterThan(0);
      });

      expect(watchCallback).not.toBeNull();

      // Record initial readDir calls
      const initialCallCount = mockReadDir.mock.calls.length;

      // Fire multiple rapid events
      act(() => {
        watchCallback!({ type: 'create', paths: [`${projectPath}/file1.ts`] });
        watchCallback!({ type: 'create', paths: [`${projectPath}/file2.ts`] });
        watchCallback!({ type: 'create', paths: [`${projectPath}/file3.ts`] });
        watchCallback!({ type: 'modify', paths: [`${projectPath}/file1.ts`] });
        watchCallback!({ type: 'remove', paths: [`${projectPath}/file2.ts`] });
      });

      // Advance past debounce period
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });

      // Should only have reloaded ONCE due to debouncing
      // (not 5 times for 5 events)
      const reloadCount = mockReadDir.mock.calls.length - initialCallCount;
      expect(reloadCount).toBe(1);
    });

    // SIDEBAR-P2-WATCH-009
    it('SIDEBAR-P2-WATCH-009: Should handle different event types', async () => {
      const projectPath = TEST_PATHS.validProject;
      let watchCallback: ((event: { type: string; paths: string[] }) => void) | null = null;

      mockWatch.mockImplementation((_path, callback, _options) => {
        watchCallback = callback;
        return Promise.resolve(mockUnwatch);
      });

      const { result } = renderHook(() => useFileTree(projectPath));

      await waitFor(() => {
        expect(result.current.entries.length).toBeGreaterThan(0);
      });

      const initialCallCount = mockReadDir.mock.calls.length;

      // Test 'create' event
      act(() => {
        watchCallback!({ type: 'create', paths: [`${projectPath}/new.ts`] });
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });

      expect(mockReadDir.mock.calls.length).toBeGreaterThan(initialCallCount);

      // Test 'remove' event
      const countAfterCreate = mockReadDir.mock.calls.length;
      act(() => {
        watchCallback!({ type: 'remove', paths: [`${projectPath}/old.ts`] });
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });

      expect(mockReadDir.mock.calls.length).toBeGreaterThan(countAfterCreate);

      // Test 'rename' event
      const countAfterRemove = mockReadDir.mock.calls.length;
      act(() => {
        watchCallback!({ type: 'rename', paths: [`${projectPath}/file.ts`] });
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });

      expect(mockReadDir.mock.calls.length).toBeGreaterThan(countAfterRemove);
    });
  });

  // =============================================================================
  // Test Suite: Error Handling
  // =============================================================================

  describe('Error Handling', () => {
    // SIDEBAR-P2-WATCH-010 (P1-TEST-006)
    it('SIDEBAR-P2-WATCH-010: Should continue working when watcher setup fails', async () => {
      const projectPath = TEST_PATHS.validProject;
      const watchError = new Error('Watch not supported');

      mockWatch.mockRejectedValue(watchError);

      const { result } = renderHook(() => useFileTree(projectPath));

      // Should still load initial entries despite watch failure
      await waitFor(() => {
        expect(result.current.entries.length).toBeGreaterThan(0);
      });

      // Should not have error state for watch failure (graceful degradation)
      expect(result.current.error).toBeNull();

      // Should log warning via logger
      expect(logger.warn).toHaveBeenCalled();
    });

    // SIDEBAR-P2-WATCH-011
    it('SIDEBAR-P2-WATCH-011: Should handle unwatch failure gracefully on unmount', async () => {
      const projectPath = TEST_PATHS.validProject;
      mockUnwatch.mockRejectedValue(new Error('Unwatch failed'));

      const { unmount } = renderHook(() => useFileTree(projectPath));

      await waitFor(() => {
        expect(mockWatch).toHaveBeenCalled();
      });

      // Should not throw when unmounting
      expect(() => unmount()).not.toThrow();
    });

    // SIDEBAR-P2-WATCH-012
    it('SIDEBAR-P2-WATCH-012: Should handle events after unmount gracefully', async () => {
      const projectPath = TEST_PATHS.validProject;
      let watchCallback: ((event: { type: string; paths: string[] }) => void) | null = null;

      mockWatch.mockImplementation((_path, callback, _options) => {
        watchCallback = callback;
        return Promise.resolve(mockUnwatch);
      });

      const { unmount } = renderHook(() => useFileTree(projectPath));

      await waitFor(() => {
        expect(mockWatch).toHaveBeenCalled();
      });

      // Unmount
      unmount();

      // Fire event after unmount - should not throw
      expect(() => {
        watchCallback!({ type: 'create', paths: [`${projectPath}/late.ts`] });
      }).not.toThrow();
    });
  });

  // =============================================================================
  // Test Suite: React 19 Strict Mode
  // =============================================================================

  describe('React 19 Strict Mode', () => {
    // SIDEBAR-P2-WATCH-013 (P1-TEST-007)
    it('SIDEBAR-P2-WATCH-013: Should not create double watcher in Strict Mode', async () => {
      const projectPath = TEST_PATHS.validProject;

      // In React 19 Strict Mode, effects run twice
      // The hook should handle this by cleaning up properly

      // First render
      const { unmount: unmount1 } = renderHook(() => useFileTree(projectPath));

      await waitFor(() => {
        expect(mockWatch).toHaveBeenCalled();
      });

      // Simulate Strict Mode re-render by unmounting and remounting
      unmount1();

      mockWatch.mockClear();
      mockUnwatch.mockClear();

      // Second render (Strict Mode simulation)
      renderHook(() => useFileTree(projectPath));

      await waitFor(() => {
        expect(mockWatch).toHaveBeenCalled();
      });

      // Should only have ONE active watcher (old one cleaned up)
      expect(mockWatch).toHaveBeenCalledTimes(1);
    });

    // SIDEBAR-P2-WATCH-014
    it('SIDEBAR-P2-WATCH-014: Should cleanup watcher before setting up new one on path change', async () => {
      const calls: string[] = [];

      mockWatch.mockImplementation((path) => {
        calls.push(`watch:${path}`);
        return Promise.resolve(() => {
          calls.push(`unwatch:${path}`);
          return Promise.resolve();
        });
      });

      const { rerender } = renderHook(
        ({ path }) => useFileTree(path),
        { initialProps: { path: 'project-A' } }
      );

      // Watch is called with full path: homeDir() + '/' + projectPath
      const fullPathA = '/Users/test/project-A';
      const fullPathB = '/Users/test/project-B';

      await waitFor(() => {
        expect(calls).toContain(`watch:${fullPathA}`);
      });

      rerender({ path: 'project-B' });

      await waitFor(() => {
        expect(calls).toContain(`unwatch:${fullPathA}`);
        expect(calls).toContain(`watch:${fullPathB}`);
      });

      // Verify order: unwatch A should happen before watch B
      const unwatchIndex = calls.indexOf(`unwatch:${fullPathA}`);
      const watchBIndex = calls.indexOf(`watch:${fullPathB}`);
      expect(unwatchIndex).toBeLessThan(watchBIndex);
    });
  });

  // =============================================================================
  // Test Suite: Expanded Directories Watching
  // =============================================================================

  describe('Expanded Directories', () => {
    // SIDEBAR-P2-WATCH-015
    it('SIDEBAR-P2-WATCH-015: Should reload expanded directory children on file event', async () => {
      const projectPath = TEST_PATHS.validProject;
      let watchCallback: ((event: { type: string; paths: string[] }) => void) | null = null;

      mockWatch.mockImplementation((_path, callback, _options) => {
        watchCallback = callback;
        return Promise.resolve(mockUnwatch);
      });

      mockReadDir
        .mockResolvedValueOnce(mockRootEntries) // Initial root
        .mockResolvedValueOnce(mockSrcChildren) // Children of src
        .mockResolvedValueOnce(mockRootEntries) // Reload root
        .mockResolvedValueOnce(mockSrcChildren); // Reload src children

      const { result } = renderHook(() => useFileTree(projectPath));

      // Wait for initial load
      await waitFor(() => {
        expect(result.current.entries.length).toBeGreaterThan(0);
      });

      // Expand 'src' directory
      await act(async () => {
        await result.current.toggleExpand('src');
      });

      await waitFor(() => {
        expect(result.current.childEntries['src']).toBeDefined();
      });

      const callCountAfterExpand = mockReadDir.mock.calls.length;

      // Trigger file event in expanded directory
      act(() => {
        watchCallback!({ type: 'create', paths: [`${projectPath}/src/newfile.ts`] });
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });

      // Should reload both root AND expanded 'src' directory
      await waitFor(() => {
        expect(mockReadDir.mock.calls.length).toBeGreaterThan(callCountAfterExpand);
      });
    });
  });
});
