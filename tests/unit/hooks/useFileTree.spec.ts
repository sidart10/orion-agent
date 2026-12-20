/**
 * useFileTree Hook Unit Tests
 * Right Sidebar Phase 2: Hooks
 *
 * Test ID Convention: SIDEBAR-P2-TREE-{SEQ}
 *
 * Tests the hook that reads directory contents via Tauri fs plugin,
 * filters ignored directories, and manages expand/collapse state.
 */

import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';

// =============================================================================
// Mocks - Must be defined before imports
// =============================================================================

// Mock Tauri fs plugin
vi.mock('@tauri-apps/plugin-fs', () => ({
  readDir: vi.fn(),
  exists: vi.fn(),
  watch: vi.fn().mockResolvedValue(vi.fn()),
}));

// Mock Tauri path API
vi.mock('@tauri-apps/api/path', () => ({
  BaseDirectory: {
    Home: 1,
  },
}));

// Mock path service
vi.mock('@/lib/path-service', () => ({
  isPathServiceReady: vi.fn(() => true),
  getHomeDir: vi.fn().mockReturnValue('/Users/test'),
}));

// Import hook and mocked dependencies after mock setup
import { useFileTree } from '@/hooks/useFileTree';
import { readDir, exists } from '@tauri-apps/plugin-fs';
import { BaseDirectory } from '@tauri-apps/api/path';
import {
  mockRootEntries,
  mockEntriesWithIgnored,
  mockSrcChildren,
  mockEmptyEntries,
  mockEntriesWithDotfiles,
  mockEntriesAllIgnored,
  mockEntriesWithNullName,
  mockComponentsChildren,
  mockSrcChildrenWithIgnored,
  TEST_PATHS,
} from '../../fixtures/fileTree';

// =============================================================================
// Setup / Teardown
// =============================================================================

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});

  // Default mock implementations
  vi.mocked(exists).mockResolvedValue(true);
  vi.mocked(readDir).mockResolvedValue(mockRootEntries);
});

afterEach(() => {
  vi.restoreAllMocks();
});

// =============================================================================
// Test Suite: Initial Directory Loading
// =============================================================================

describe('useFileTree Hook', () => {
  describe('Initial Directory Loading', () => {
    // SIDEBAR-P2-TREE-001
    it('SIDEBAR-P2-TREE-001: Should read root directory on mount when path provided', async () => {
      const projectPath = TEST_PATHS.validProject;

      renderHook(() => useFileTree(projectPath));

      await waitFor(() => {
        expect(readDir).toHaveBeenCalledWith(projectPath, {
          baseDir: BaseDirectory.Home,
        });
      });
    });

    // SIDEBAR-P2-TREE-002
    it('SIDEBAR-P2-TREE-002: Should not read directory when path is null', async () => {
      const { result } = renderHook(() => useFileTree(null));

      // Give time for any async operations
      await new Promise((r) => setTimeout(r, 50));

      expect(readDir).not.toHaveBeenCalled();
      expect(result.current.entries).toEqual([]);
    });

    // SIDEBAR-P2-TREE-003
    it('SIDEBAR-P2-TREE-003: Should not read directory when path is empty string', async () => {
      const { result } = renderHook(() => useFileTree(''));

      await new Promise((r) => setTimeout(r, 50));

      expect(readDir).not.toHaveBeenCalled();
      expect(result.current.entries).toEqual([]);
    });

    // SIDEBAR-P2-TREE-004
    it('SIDEBAR-P2-TREE-004: Should check path exists before reading', async () => {
      const projectPath = TEST_PATHS.validProject;

      renderHook(() => useFileTree(projectPath));

      await waitFor(() => {
        expect(exists).toHaveBeenCalledWith(projectPath, {
          baseDir: BaseDirectory.Home,
        });
      });

      // exists should be called before readDir
      const existsCallOrder = vi.mocked(exists).mock.invocationCallOrder[0];
      const readDirCallOrder = vi.mocked(readDir).mock.invocationCallOrder[0];
      expect(existsCallOrder).toBeLessThan(readDirCallOrder);
    });
  });

  // =============================================================================
  // Test Suite: Path Validation
  // =============================================================================

  describe('Path Validation', () => {
    // SIDEBAR-P2-TREE-005
    it('SIDEBAR-P2-TREE-005: Should return error when path does not exist', async () => {
      vi.mocked(exists).mockResolvedValue(false);

      const { result } = renderHook(() => useFileTree(TEST_PATHS.nonexistent));

      await waitFor(() => {
        expect(result.current.error).toBe('Project folder not found');
      });

      expect(result.current.entries).toEqual([]);
      expect(readDir).not.toHaveBeenCalled();
    });

    // SIDEBAR-P2-TREE-006
    it('SIDEBAR-P2-TREE-006: Should use consistent BaseDirectory for exists and readDir', async () => {
      const projectPath = TEST_PATHS.validProject;

      renderHook(() => useFileTree(projectPath));

      await waitFor(() => {
        expect(exists).toHaveBeenCalledWith(projectPath, {
          baseDir: BaseDirectory.Home,
        });
        expect(readDir).toHaveBeenCalledWith(projectPath, {
          baseDir: BaseDirectory.Home,
        });
      });
    });
  });

  // =============================================================================
  // Test Suite: Directory Entry Filtering
  // =============================================================================

  describe('Directory Entry Filtering', () => {
    // SIDEBAR-P2-TREE-007
    it('SIDEBAR-P2-TREE-007: Should filter out node_modules', async () => {
      vi.mocked(readDir).mockResolvedValue([
        { name: 'src', isDirectory: true, isFile: false, isSymlink: false },
        { name: 'node_modules', isDirectory: true, isFile: false, isSymlink: false },
      ]);

      const { result } = renderHook(() => useFileTree(TEST_PATHS.validProject));

      await waitFor(() => {
        expect(result.current.entries).toHaveLength(1);
        expect(result.current.entries[0].name).toBe('src');
      });
    });

    // SIDEBAR-P2-TREE-008
    it('SIDEBAR-P2-TREE-008: Should filter out .git', async () => {
      vi.mocked(readDir).mockResolvedValue([
        { name: 'src', isDirectory: true, isFile: false, isSymlink: false },
        { name: '.git', isDirectory: true, isFile: false, isSymlink: false },
      ]);

      const { result } = renderHook(() => useFileTree(TEST_PATHS.validProject));

      await waitFor(() => {
        const names = result.current.entries.map((e) => e.name);
        expect(names).not.toContain('.git');
        expect(names).toContain('src');
      });
    });

    // SIDEBAR-P2-TREE-009
    it('SIDEBAR-P2-TREE-009: Should filter out .next', async () => {
      vi.mocked(readDir).mockResolvedValue([
        { name: 'src', isDirectory: true, isFile: false, isSymlink: false },
        { name: '.next', isDirectory: true, isFile: false, isSymlink: false },
      ]);

      const { result } = renderHook(() => useFileTree(TEST_PATHS.validProject));

      await waitFor(() => {
        const names = result.current.entries.map((e) => e.name);
        expect(names).not.toContain('.next');
      });
    });

    // SIDEBAR-P2-TREE-010
    it('SIDEBAR-P2-TREE-010: Should filter out dist and build', async () => {
      vi.mocked(readDir).mockResolvedValue([
        { name: 'src', isDirectory: true, isFile: false, isSymlink: false },
        { name: 'dist', isDirectory: true, isFile: false, isSymlink: false },
        { name: 'build', isDirectory: true, isFile: false, isSymlink: false },
      ]);

      const { result } = renderHook(() => useFileTree(TEST_PATHS.validProject));

      await waitFor(() => {
        const names = result.current.entries.map((e) => e.name);
        expect(names).not.toContain('dist');
        expect(names).not.toContain('build');
        expect(names).toContain('src');
      });
    });

    // SIDEBAR-P2-TREE-011
    it('SIDEBAR-P2-TREE-011: Should filter out .turbo', async () => {
      vi.mocked(readDir).mockResolvedValue([
        { name: 'src', isDirectory: true, isFile: false, isSymlink: false },
        { name: '.turbo', isDirectory: true, isFile: false, isSymlink: false },
      ]);

      const { result } = renderHook(() => useFileTree(TEST_PATHS.validProject));

      await waitFor(() => {
        const names = result.current.entries.map((e) => e.name);
        expect(names).not.toContain('.turbo');
      });
    });

    // SIDEBAR-P2-TREE-012
    it('SIDEBAR-P2-TREE-012: Should filter out __pycache__', async () => {
      vi.mocked(readDir).mockResolvedValue([
        { name: 'src', isDirectory: true, isFile: false, isSymlink: false },
        { name: '__pycache__', isDirectory: true, isFile: false, isSymlink: false },
      ]);

      const { result } = renderHook(() => useFileTree(TEST_PATHS.validProject));

      await waitFor(() => {
        const names = result.current.entries.map((e) => e.name);
        expect(names).not.toContain('__pycache__');
      });
    });

    // SIDEBAR-P2-TREE-013
    it('SIDEBAR-P2-TREE-013: Should filter out .venv', async () => {
      vi.mocked(readDir).mockResolvedValue([
        { name: 'src', isDirectory: true, isFile: false, isSymlink: false },
        { name: '.venv', isDirectory: true, isFile: false, isSymlink: false },
      ]);

      const { result } = renderHook(() => useFileTree(TEST_PATHS.validProject));

      await waitFor(() => {
        const names = result.current.entries.map((e) => e.name);
        expect(names).not.toContain('.venv');
      });
    });

    // SIDEBAR-P2-TREE-014
    it('SIDEBAR-P2-TREE-014: Should filter out target (Rust)', async () => {
      vi.mocked(readDir).mockResolvedValue([
        { name: 'src', isDirectory: true, isFile: false, isSymlink: false },
        { name: 'target', isDirectory: true, isFile: false, isSymlink: false },
      ]);

      const { result } = renderHook(() => useFileTree(TEST_PATHS.validProject));

      await waitFor(() => {
        const names = result.current.entries.map((e) => e.name);
        expect(names).not.toContain('target');
      });
    });

    // SIDEBAR-P2-TREE-015
    it('SIDEBAR-P2-TREE-015: Should filter out .DS_Store', async () => {
      vi.mocked(readDir).mockResolvedValue([
        { name: 'src', isDirectory: true, isFile: false, isSymlink: false },
        { name: '.DS_Store', isDirectory: false, isFile: true, isSymlink: false },
      ]);

      const { result } = renderHook(() => useFileTree(TEST_PATHS.validProject));

      await waitFor(() => {
        const names = result.current.entries.map((e) => e.name);
        expect(names).not.toContain('.DS_Store');
      });
    });

    // SIDEBAR-P2-TREE-016
    it('SIDEBAR-P2-TREE-016: Should filter out .idea and .vscode', async () => {
      vi.mocked(readDir).mockResolvedValue([
        { name: 'src', isDirectory: true, isFile: false, isSymlink: false },
        { name: '.idea', isDirectory: true, isFile: false, isSymlink: false },
        { name: '.vscode', isDirectory: true, isFile: false, isSymlink: false },
      ]);

      const { result } = renderHook(() => useFileTree(TEST_PATHS.validProject));

      await waitFor(() => {
        const names = result.current.entries.map((e) => e.name);
        expect(names).not.toContain('.idea');
        expect(names).not.toContain('.vscode');
        expect(names).toContain('src');
      });
    });

    // SIDEBAR-P2-TREE-016b
    it('SIDEBAR-P2-TREE-016b: Should filter out Orion internal files (.yaml, .yml, .orion)', async () => {
      vi.mocked(readDir).mockResolvedValue([
        { name: 'src', isDirectory: true, isFile: false, isSymlink: false },
        { name: '_meta.yaml', isDirectory: false, isFile: true, isSymlink: false },
        { name: '_index.yaml', isDirectory: false, isFile: true, isSymlink: false },
        { name: 'tasks.yaml', isDirectory: false, isFile: true, isSymlink: false },
        { name: 'config.yml', isDirectory: false, isFile: true, isSymlink: false },
        { name: '.orion', isDirectory: true, isFile: false, isSymlink: false },
        { name: 'CLAUDE.md', isDirectory: false, isFile: true, isSymlink: false },
        { name: 'notes.md', isDirectory: false, isFile: true, isSymlink: false },
      ]);

      const { result } = renderHook(() => useFileTree(TEST_PATHS.validProject));

      await waitFor(() => {
        const names = result.current.entries.map((e) => e.name);
        expect(names).not.toContain('_meta.yaml');
        expect(names).not.toContain('_index.yaml');
        expect(names).not.toContain('tasks.yaml');
        expect(names).not.toContain('config.yml');
        expect(names).not.toContain('.orion');
        expect(names).toContain('CLAUDE.md');
        expect(names).toContain('src');
        expect(names).toContain('notes.md');
      });
    });

    // SIDEBAR-P2-TREE-017
    it('SIDEBAR-P2-TREE-017: Should NOT filter regular dotfiles like .env', async () => {
      vi.mocked(readDir).mockResolvedValue(mockEntriesWithDotfiles);

      const { result } = renderHook(() => useFileTree(TEST_PATHS.validProject));

      await waitFor(() => {
        const names = result.current.entries.map((e) => e.name);
        expect(names).toContain('.env');
        expect(names).toContain('.gitignore');
        expect(names).toContain('.eslintrc.js');
        expect(names).toContain('src');
      });
    });

    // SIDEBAR-P2-TREE-018
    it('SIDEBAR-P2-TREE-018: Should pass through normal files and folders', async () => {
      vi.mocked(readDir).mockResolvedValue([
        { name: 'src', isDirectory: true, isFile: false, isSymlink: false },
        { name: 'README.md', isDirectory: false, isFile: true, isSymlink: false },
        { name: 'package.json', isDirectory: false, isFile: true, isSymlink: false },
      ]);

      const { result } = renderHook(() => useFileTree(TEST_PATHS.validProject));

      await waitFor(() => {
        const names = result.current.entries.map((e) => e.name);
        expect(names).toContain('src');
        expect(names).toContain('README.md');
        expect(names).toContain('package.json');
        expect(result.current.entries).toHaveLength(3);
      });
    });
  });

  // =============================================================================
  // Test Suite: Expand/Collapse State
  // =============================================================================

  describe('Expand/Collapse State', () => {
    // SIDEBAR-P2-TREE-019
    it('SIDEBAR-P2-TREE-019: Should start with all folders collapsed', async () => {
      const { result } = renderHook(() => useFileTree(TEST_PATHS.validProject));

      await waitFor(() => {
        expect(result.current.entries.length).toBeGreaterThan(0);
      });

      // expandedPaths should be empty
      expect(result.current.expandedPaths.size).toBe(0);
    });

    // SIDEBAR-P2-TREE-020
    it('SIDEBAR-P2-TREE-020: Should add path to expanded when toggleExpand called', async () => {
      vi.mocked(readDir)
        .mockResolvedValueOnce(mockRootEntries)
        .mockResolvedValueOnce(mockSrcChildren);

      const { result } = renderHook(() => useFileTree(TEST_PATHS.validProject));

      await waitFor(() => {
        expect(result.current.entries.length).toBeGreaterThan(0);
      });

      await act(async () => {
        await result.current.toggleExpand('src');
      });

      expect(result.current.isExpanded('src')).toBe(true);
    });

    // SIDEBAR-P2-TREE-021
    it('SIDEBAR-P2-TREE-021: Should remove path from expanded when toggleExpand called again', async () => {
      vi.mocked(readDir)
        .mockResolvedValueOnce(mockRootEntries)
        .mockResolvedValueOnce(mockSrcChildren);

      const { result } = renderHook(() => useFileTree(TEST_PATHS.validProject));

      await waitFor(() => {
        expect(result.current.entries.length).toBeGreaterThan(0);
      });

      // Expand
      await act(async () => {
        await result.current.toggleExpand('src');
      });
      expect(result.current.isExpanded('src')).toBe(true);

      // Collapse
      await act(async () => {
        await result.current.toggleExpand('src');
      });
      expect(result.current.isExpanded('src')).toBe(false);
    });

    // SIDEBAR-P2-TREE-022
    it('SIDEBAR-P2-TREE-022: Should check isExpanded correctly', async () => {
      vi.mocked(readDir)
        .mockResolvedValueOnce(mockRootEntries)
        .mockResolvedValueOnce(mockSrcChildren);

      const { result } = renderHook(() => useFileTree(TEST_PATHS.validProject));

      await waitFor(() => {
        expect(result.current.entries.length).toBeGreaterThan(0);
      });

      await act(async () => {
        await result.current.toggleExpand('src');
      });

      expect(result.current.isExpanded('src')).toBe(true);
      expect(result.current.isExpanded('other')).toBe(false);
      expect(result.current.isExpanded('tests')).toBe(false);
    });
  });

  // =============================================================================
  // Test Suite: Lazy Loading Children
  // =============================================================================

  describe('Lazy Loading Children', () => {
    // SIDEBAR-P2-TREE-023
    it('SIDEBAR-P2-TREE-023: Should load children when folder first expanded', async () => {
      const projectPath = TEST_PATHS.validProject;
      vi.mocked(readDir)
        .mockResolvedValueOnce(mockRootEntries) // Root
        .mockResolvedValueOnce(mockSrcChildren); // Children of src

      const { result } = renderHook(() => useFileTree(projectPath));

      await waitFor(() => {
        expect(result.current.entries.length).toBeGreaterThan(0);
      });

      await act(async () => {
        await result.current.toggleExpand('src');
      });

      await waitFor(() => {
        expect(readDir).toHaveBeenCalledWith(`${projectPath}/src`, {
          baseDir: BaseDirectory.Home,
        });
      });

      // Children should be stored
      expect(result.current.childEntries['src']).toBeDefined();
    });

    // SIDEBAR-P2-TREE-024
    it('SIDEBAR-P2-TREE-024: Should not reload children if already loaded', async () => {
      vi.mocked(readDir)
        .mockResolvedValueOnce(mockRootEntries)
        .mockResolvedValueOnce(mockSrcChildren);

      const { result } = renderHook(() => useFileTree(TEST_PATHS.validProject));

      await waitFor(() => {
        expect(result.current.entries.length).toBeGreaterThan(0);
      });

      // Expand
      await act(async () => {
        await result.current.toggleExpand('src');
      });

      await waitFor(() => {
        expect(result.current.childEntries['src']).toBeDefined();
      });

      // Track call count after first expand
      const callCountAfterExpand = vi.mocked(readDir).mock.calls.length;

      // Collapse
      await act(async () => {
        await result.current.toggleExpand('src');
      });

      // Expand again
      await act(async () => {
        await result.current.toggleExpand('src');
      });

      // Should NOT have called readDir again
      expect(vi.mocked(readDir).mock.calls.length).toBe(callCountAfterExpand);
    });

    // SIDEBAR-P2-TREE-025
    it('SIDEBAR-P2-TREE-025: Should store children keyed by parent path', async () => {
      vi.mocked(readDir)
        .mockResolvedValueOnce(mockRootEntries)
        .mockResolvedValueOnce(mockSrcChildren);

      const { result } = renderHook(() => useFileTree(TEST_PATHS.validProject));

      await waitFor(() => {
        expect(result.current.entries.length).toBeGreaterThan(0);
      });

      await act(async () => {
        await result.current.toggleExpand('src');
      });

      await waitFor(() => {
        const srcChildren = result.current.childEntries['src'];
        expect(srcChildren).toBeDefined();
        expect(srcChildren).toHaveLength(mockSrcChildren.length);
        expect(srcChildren.map((c) => c.name)).toContain('components');
      });
    });

    // SIDEBAR-P2-TREE-026
    it('SIDEBAR-P2-TREE-026: Should apply filtering to children', async () => {
      vi.mocked(readDir)
        .mockResolvedValueOnce(mockRootEntries)
        .mockResolvedValueOnce(mockSrcChildrenWithIgnored); // Has node_modules

      const { result } = renderHook(() => useFileTree(TEST_PATHS.validProject));

      await waitFor(() => {
        expect(result.current.entries.length).toBeGreaterThan(0);
      });

      await act(async () => {
        await result.current.toggleExpand('src');
      });

      await waitFor(() => {
        const srcChildren = result.current.childEntries['src'];
        const names = srcChildren.map((c) => c.name);
        expect(names).toContain('components');
        expect(names).toContain('hooks');
        expect(names).not.toContain('node_modules');
      });
    });
  });

  // =============================================================================
  // Test Suite: Loading States
  // =============================================================================

  describe('Loading States', () => {
    // SIDEBAR-P2-TREE-027
    it('SIDEBAR-P2-TREE-027: Should set isLoading true while reading root', async () => {
      let resolveReadDir: (entries: typeof mockRootEntries) => void;
      const pendingPromise = new Promise<typeof mockRootEntries>((resolve) => {
        resolveReadDir = resolve;
      });

      vi.mocked(readDir).mockReturnValue(pendingPromise);

      const { result } = renderHook(() => useFileTree(TEST_PATHS.validProject));

      // Initially should be loading
      await waitFor(() => {
        expect(result.current.isLoading).toBe(true);
      });

      // Resolve
      act(() => {
        resolveReadDir!(mockRootEntries);
      });

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
      });
    });

    // SIDEBAR-P2-TREE-028
    it('SIDEBAR-P2-TREE-028: Should set isLoading false after root loads', async () => {
      vi.mocked(readDir).mockResolvedValue(mockRootEntries);

      const { result } = renderHook(() => useFileTree(TEST_PATHS.validProject));

      await waitFor(() => {
        expect(result.current.isLoading).toBe(false);
        expect(result.current.entries.length).toBeGreaterThan(0);
      });
    });

    // SIDEBAR-P2-TREE-029
    it('SIDEBAR-P2-TREE-029: Should track loading state per folder for children (optional)', async () => {
      // This is an optional feature - test that the hook doesn't break
      // when expanding multiple folders

      vi.mocked(readDir)
        .mockResolvedValueOnce(mockRootEntries)
        .mockResolvedValueOnce(mockSrcChildren)
        .mockResolvedValueOnce(mockComponentsChildren);

      const { result } = renderHook(() => useFileTree(TEST_PATHS.validProject));

      await waitFor(() => {
        expect(result.current.entries.length).toBeGreaterThan(0);
      });

      // Expand src
      await act(async () => {
        await result.current.toggleExpand('src');
      });

      await waitFor(() => {
        expect(result.current.childEntries['src']).toBeDefined();
      });

      // Hook should continue to function
      expect(result.current.isLoading).toBe(false);
    });
  });

  // =============================================================================
  // Test Suite: Error Handling
  // =============================================================================

  describe('Error Handling', () => {
    // SIDEBAR-P2-TREE-030
    it('SIDEBAR-P2-TREE-030: Should set error when readDir fails', async () => {
      // Reset mock completely, then set rejection for all calls
      vi.mocked(readDir).mockReset();
      vi.mocked(readDir).mockRejectedValue(new Error('Access denied'));

      const { result } = renderHook(() => useFileTree(TEST_PATHS.validProject));

      await waitFor(() => {
        expect(result.current.error).toBe('Failed to read project folder');
      });
    });

    // SIDEBAR-P2-TREE-031
    it('SIDEBAR-P2-TREE-031: Should log error to console on readDir failure', async () => {
      const consoleSpy = vi.spyOn(console, 'error');
      vi.mocked(readDir).mockRejectedValue(new Error('Permission denied'));

      renderHook(() => useFileTree(TEST_PATHS.validProject));

      await waitFor(() => {
        expect(consoleSpy).toHaveBeenCalledWith(
          expect.stringContaining('[FileTree]'),
          expect.any(Error)
        );
      });
    });

    // SIDEBAR-P2-TREE-032
    it('SIDEBAR-P2-TREE-032: Should handle permission denied error', async () => {
      vi.mocked(readDir).mockRejectedValue(new Error('EPERM: operation not permitted'));

      const { result } = renderHook(() => useFileTree(TEST_PATHS.validProject));

      await waitFor(() => {
        // Should have user-friendly error message
        expect(result.current.error).toBeTruthy();
        expect(result.current.entries).toEqual([]);
      });
    });

    // SIDEBAR-P2-TREE-033
    it('SIDEBAR-P2-TREE-033: Should clear error when path changes', async () => {
      // First path fails
      vi.mocked(readDir).mockRejectedValueOnce(new Error('Access denied'));

      const { result, rerender } = renderHook(
        ({ path }) => useFileTree(path),
        { initialProps: { path: TEST_PATHS.nonexistent as string } }
      );

      await waitFor(() => {
        expect(result.current.error).toBeTruthy();
      });

      // Second path succeeds
      vi.mocked(exists).mockResolvedValue(true);
      vi.mocked(readDir).mockResolvedValue(mockRootEntries);

      rerender({ path: TEST_PATHS.validProject });

      await waitFor(() => {
        expect(result.current.error).toBeNull();
        expect(result.current.entries.length).toBeGreaterThan(0);
      });
    });
  });

  // =============================================================================
  // Test Suite: Path Change Behavior
  // =============================================================================

  describe('Path Change Behavior', () => {
    // SIDEBAR-P2-TREE-034
    it('SIDEBAR-P2-TREE-034: Should reload when projectPath changes', async () => {
      vi.mocked(readDir)
        .mockResolvedValueOnce(mockRootEntries)
        .mockResolvedValueOnce(mockSrcChildren);

      const { rerender } = renderHook(
        ({ path }) => useFileTree(path),
        { initialProps: { path: 'project-A' } }
      );

      await waitFor(() => {
        expect(readDir).toHaveBeenCalledWith('project-A', expect.any(Object));
      });

      vi.mocked(readDir).mockClear();

      rerender({ path: 'project-B' });

      await waitFor(() => {
        expect(readDir).toHaveBeenCalledWith('project-B', expect.any(Object));
      });
    });

    // SIDEBAR-P2-TREE-035
    it('SIDEBAR-P2-TREE-035: Should clear entries when path changes', async () => {
      vi.mocked(readDir).mockResolvedValue(mockRootEntries);

      const { result, rerender } = renderHook(
        ({ path }) => useFileTree(path),
        { initialProps: { path: 'project-A' } }
      );

      await waitFor(() => {
        expect(result.current.entries.length).toBeGreaterThan(0);
      });

      // Path changes - entries should be cleared and reloaded
      vi.mocked(readDir).mockResolvedValue(mockSrcChildren);

      rerender({ path: 'project-B' });

      // After change, new entries from B should be loaded
      await waitFor(() => {
        const names = result.current.entries.map((e) => e.name);
        expect(names).toContain('components'); // from mockSrcChildren
      });
    });

    // SIDEBAR-P2-TREE-036
    it('SIDEBAR-P2-TREE-036: Should reset expanded state when path changes', async () => {
      vi.mocked(readDir)
        .mockResolvedValueOnce(mockRootEntries)
        .mockResolvedValueOnce(mockSrcChildren)
        .mockResolvedValueOnce(mockRootEntries);

      const { result, rerender } = renderHook(
        ({ path }) => useFileTree(path),
        { initialProps: { path: 'project-A' } }
      );

      await waitFor(() => {
        expect(result.current.entries.length).toBeGreaterThan(0);
      });

      // Expand src
      await act(async () => {
        await result.current.toggleExpand('src');
      });
      expect(result.current.isExpanded('src')).toBe(true);

      // Change path
      rerender({ path: 'project-B' });

      await waitFor(() => {
        // expandedPaths should be reset
        expect(result.current.expandedPaths.size).toBe(0);
        expect(result.current.isExpanded('src')).toBe(false);
      });
    });

    // SIDEBAR-P2-TREE-037
    it('SIDEBAR-P2-TREE-037: Should clear children cache when path changes', async () => {
      vi.mocked(readDir)
        .mockResolvedValueOnce(mockRootEntries)
        .mockResolvedValueOnce(mockSrcChildren)
        .mockResolvedValueOnce(mockRootEntries);

      const { result, rerender } = renderHook(
        ({ path }) => useFileTree(path),
        { initialProps: { path: 'project-A' } }
      );

      await waitFor(() => {
        expect(result.current.entries.length).toBeGreaterThan(0);
      });

      // Load children for src
      await act(async () => {
        await result.current.toggleExpand('src');
      });

      await waitFor(() => {
        expect(result.current.childEntries['src']).toBeDefined();
      });

      // Change path
      rerender({ path: 'project-B' });

      await waitFor(() => {
        // childEntries should be reset
        expect(Object.keys(result.current.childEntries)).toHaveLength(0);
      });
    });
  });

  // =============================================================================
  // Test Suite: Edge Cases
  // =============================================================================

  describe('Edge Cases', () => {
    // SIDEBAR-P2-TREE-038
    it('SIDEBAR-P2-TREE-038: Should handle empty directory', async () => {
      vi.mocked(readDir).mockResolvedValue(mockEmptyEntries);

      const { result } = renderHook(() => useFileTree(TEST_PATHS.validProject));

      await waitFor(() => {
        expect(result.current.entries).toEqual([]);
        expect(result.current.error).toBeNull(); // Empty is valid, not error
        expect(result.current.isLoading).toBe(false);
      });
    });

    // SIDEBAR-P2-TREE-039
    it('SIDEBAR-P2-TREE-039: Should handle entries with null name', async () => {
      vi.mocked(readDir).mockResolvedValue(mockEntriesWithNullName);

      const { result } = renderHook(() => useFileTree(TEST_PATHS.validProject));

      await waitFor(() => {
        // Null-named entry should be filtered out
        expect(result.current.entries).toHaveLength(1);
        expect(result.current.entries[0].name).toBe('valid');
      });
    });

    // SIDEBAR-P2-TREE-040
    it('SIDEBAR-P2-TREE-040: Should distinguish files from directories', async () => {
      vi.mocked(readDir).mockResolvedValue([
        { name: 'src', isDirectory: true, isFile: false, isSymlink: false },
        { name: 'README.md', isDirectory: false, isFile: true, isSymlink: false },
      ]);

      const { result } = renderHook(() => useFileTree(TEST_PATHS.validProject));

      await waitFor(() => {
        const src = result.current.entries.find((e) => e.name === 'src');
        const readme = result.current.entries.find((e) => e.name === 'README.md');

        expect(src?.isDirectory).toBe(true);
        expect(readme?.isDirectory).toBe(false);
        expect(readme?.isFile).toBe(true);
      });
    });

    // SIDEBAR-P2-TREE-041
    it('SIDEBAR-P2-TREE-041: Should handle deeply nested expansion', async () => {
      const projectPath = TEST_PATHS.validProject;

      vi.mocked(readDir)
        .mockResolvedValueOnce(mockRootEntries) // Root
        .mockResolvedValueOnce(mockSrcChildren) // src
        .mockResolvedValueOnce(mockComponentsChildren) // src/components
        .mockResolvedValueOnce([]); // src/components/ui (empty)

      const { result } = renderHook(() => useFileTree(projectPath));

      await waitFor(() => {
        expect(result.current.entries.length).toBeGreaterThan(0);
      });

      // Expand src
      await act(async () => {
        await result.current.toggleExpand('src');
      });

      await waitFor(() => {
        expect(result.current.childEntries['src']).toBeDefined();
      });

      // Expand src/components
      await act(async () => {
        await result.current.toggleExpand('src/components');
      });

      await waitFor(() => {
        expect(readDir).toHaveBeenCalledWith(`${projectPath}/src/components`, expect.any(Object));
      });

      // Expand src/components/ui
      await act(async () => {
        await result.current.toggleExpand('src/components/ui');
      });

      await waitFor(() => {
        expect(readDir).toHaveBeenCalledWith(`${projectPath}/src/components/ui`, expect.any(Object));
      });

      // All levels should be expanded
      expect(result.current.isExpanded('src')).toBe(true);
      expect(result.current.isExpanded('src/components')).toBe(true);
      expect(result.current.isExpanded('src/components/ui')).toBe(true);
    });

    // SIDEBAR-P2-TREE-042
    it('SIDEBAR-P2-TREE-042: Should cleanup pending requests on unmount', async () => {
      let resolveReadDir: (entries: typeof mockRootEntries) => void;
      const pendingPromise = new Promise<typeof mockRootEntries>((resolve) => {
        resolveReadDir = resolve;
      });

      vi.mocked(readDir).mockReturnValue(pendingPromise);
      const consoleSpy = vi.spyOn(console, 'error');

      const { unmount } = renderHook(() => useFileTree(TEST_PATHS.validProject));

      // Unmount before promise resolves
      unmount();

      // Resolve after unmount
      act(() => {
        resolveReadDir!(mockRootEntries);
      });

      // Give time for any errant state updates
      await new Promise((r) => setTimeout(r, 100));

      // Should not have any React warnings about unmounted component
      // Check that no "state update on unmounted component" error was logged
      const unmountedWarnings = consoleSpy.mock.calls.filter(
        (call) =>
          typeof call[0] === 'string' &&
          call[0].includes('unmounted')
      );
      expect(unmountedWarnings).toHaveLength(0);
    });
  });
});
