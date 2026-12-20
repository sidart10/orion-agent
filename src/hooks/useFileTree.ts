/**
 * useFileTree Hook
 * Right Sidebar Phase 2: Hooks
 *
 * Reads directory contents via Tauri fs plugin, filters ignored directories,
 * and manages expand/collapse state with lazy loading.
 *
 * @example
 * ```tsx
 * function FileTree({ projectPath }) {
 *   const { entries, isLoading, error, toggleExpand, isExpanded, childEntries } = useFileTree(projectPath);
 *   // Render tree...
 * }
 * ```
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { readDir, exists, watch } from '@tauri-apps/plugin-fs';
import type { DirEntry, UnwatchFn, WatchEvent } from '@tauri-apps/plugin-fs';
import { BaseDirectory } from '@tauri-apps/api/path';
import { getHomeDir, isPathServiceReady } from '@/lib/path-service';
import { isAbsoluteProjectPath } from '@/lib/para/project-path';
import { shouldIgnore } from '@/lib/canvas/file-ignore';
import { logger } from '@/lib/logger';

/** Simple string hash for localStorage key derivation */
function hashPath(path: string): string {
  let hash = 0;
  for (let i = 0; i < path.length; i++) {
    hash = ((hash << 5) - hash + path.charCodeAt(i)) | 0;
  }
  return Math.abs(hash).toString(36);
}

/** Build localStorage key for tree state persistence */
function treeStateKey(projectPath: string): string {
  return `orion:tree-state:${hashPath(projectPath)}`;
}

/** Read persisted expanded paths from localStorage */
function readPersistedPaths(projectPath: string): Set<string> {
  try {
    const raw = localStorage.getItem(treeStateKey(projectPath));
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return new Set(parsed);
  } catch {
    // Corrupt data -- fall back to empty
  }
  return new Set();
}

/** Write expanded paths to localStorage */
function writePersistedPaths(projectPath: string, paths: Set<string>): void {
  try {
    localStorage.setItem(treeStateKey(projectPath), JSON.stringify([...paths]));
  } catch {
    // Storage full or unavailable -- silently ignore
  }
}

/**
 * Hook for reading and managing a file tree
 *
 * @param projectPath - Absolute path or path relative to Home directory
 * @returns File tree state and actions
 */
export function useFileTree(projectPath: string | null) {
  const isAbsolute = projectPath ? isAbsoluteProjectPath(projectPath) : false;
  const [entries, setEntries] = useState<DirEntry[]>([]);
  const [childEntries, setChildEntries] = useState<Record<string, DirEntry[]>>({});
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set());
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const unwatchRef = useRef<UnwatchFn | null>(null);
  const debounceRef = useRef<NodeJS.Timeout | null>(null);
  const expandedPathsRef = useRef<Set<string>>(new Set());
  const persistDebounceRef = useRef<NodeJS.Timeout | null>(null);

  // Keep ref in sync with state (for watcher callback to access current value)
  useEffect(() => {
    expandedPathsRef.current = expandedPaths;
  }, [expandedPaths]);

  // Persist expanded paths to localStorage (debounced 500ms)
  useEffect(() => {
    if (!projectPath) return;
    if (persistDebounceRef.current) {
      clearTimeout(persistDebounceRef.current);
    }
    persistDebounceRef.current = setTimeout(() => {
      writePersistedPaths(projectPath, expandedPaths);
      persistDebounceRef.current = null;
    }, 500);
    return () => {
      if (persistDebounceRef.current) {
        clearTimeout(persistDebounceRef.current);
        persistDebounceRef.current = null;
      }
    };
  }, [expandedPaths, projectPath]);

  // Load root directory entries (reusable for initial load and watcher refresh)
  const loadRootEntries = useCallback(async () => {
    if (!projectPath || !mountedRef.current) return;

    try {
      // CRITICAL: Check exists() before readDir() to avoid crashes
      const pathExists = isAbsolute
        ? await exists(projectPath)
        : await exists(projectPath, { baseDir: BaseDirectory.Home });
      if (!mountedRef.current) return;

      if (!pathExists) {
        setError('Project folder not found');
        setEntries([]);
        return;
      }

      // Read directory — absolute paths don't need baseDir
      const items = isAbsolute
        ? await readDir(projectPath)
        : await readDir(projectPath, { baseDir: BaseDirectory.Home });
      if (!mountedRef.current) return;

      // Filter ignored patterns
      const filtered = items.filter((item) => !shouldIgnore(item.name));
      setEntries(filtered);
      setError(null);
    } catch (err) {
      logger.error('[FileTree] Failed to load directory:', err);
      if (mountedRef.current) {
        setError('Failed to read project folder');
        setEntries([]);
      }
    }
  }, [projectPath, isAbsolute]);

  // Reload children for all currently expanded folders
  const reloadExpandedChildren = useCallback(async () => {
    if (!projectPath || !mountedRef.current) return;

    const currentExpanded = expandedPathsRef.current;
    if (currentExpanded.size === 0) return;

    const newChildEntries: Record<string, DirEntry[]> = {};

    for (const expandedPath of currentExpanded) {
      try {
        const fullPath = `${projectPath}/${expandedPath}`;
        const items = isAbsolute
          ? await readDir(fullPath)
          : await readDir(fullPath, { baseDir: BaseDirectory.Home });
        const filtered = items.filter((item) => !shouldIgnore(item.name));
        newChildEntries[expandedPath] = filtered;
      } catch (err) {
        logger.warn(`[FileTree] Failed to reload children for ${expandedPath}:`, err);
        // Keep empty array so folder shows as empty rather than stale
        newChildEntries[expandedPath] = [];
      }
    }

    if (mountedRef.current) {
      setChildEntries(newChildEntries);
    }
  }, [projectPath, isAbsolute]);

  // Load root directory and setup watcher
  useEffect(() => {
    mountedRef.current = true;

    // Cleanup previous watcher
    if (unwatchRef.current) {
      try {
        unwatchRef.current();
      } catch (err) {
        logger.warn('[FileTree] Unwatch failed:', err);
      }
      unwatchRef.current = null;
    }

    // Clear any pending debounce
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }

    // Reset state on path change, restoring persisted expanded paths
    setEntries([]);
    setChildEntries({});
    const persisted = projectPath ? readPersistedPaths(projectPath) : new Set<string>();
    setExpandedPaths(persisted);
    setError(null);

    // Skip if no path or empty path
    if (!projectPath) {
      setIsLoading(false);
      return;
    }

    // Set loading synchronously to prevent "No files yet" flash
    setIsLoading(true);

    // Initial load (also restore children for persisted expanded paths)
    (async () => {
      await loadRootEntries();
      if (mountedRef.current && persisted.size > 0) {
        await reloadExpandedChildren();
      }
      if (mountedRef.current) {
        setIsLoading(false);
      }
    })();

    // Setup watcher (skip if path service not yet initialized)
    const setupWatcher = async () => {
      try {
        if (!isPathServiceReady()) return;
        const fullPath = isAbsolute ? projectPath : `${getHomeDir()}/${projectPath}`;

        unwatchRef.current = await watch(
          fullPath,
          (_event: WatchEvent) => {
            // Debounce rapid changes (e.g., git operations)
            if (debounceRef.current) {
              clearTimeout(debounceRef.current);
            }
            debounceRef.current = setTimeout(async () => {
              if (mountedRef.current) {
                // Reload root entries
                await loadRootEntries();
                // Reload all expanded folders (not just clear cache)
                await reloadExpandedChildren();
              }
              debounceRef.current = null;
            }, 150);
          },
          { recursive: true }
        );
      } catch (err) {
        logger.warn('[FileTree] Failed to setup watcher:', err);
        // Non-fatal: tree still works, just no live updates
      }
    };

    setupWatcher();

    // Cleanup on unmount
    return () => {
      mountedRef.current = false;
      if (unwatchRef.current) {
        try {
          unwatchRef.current();
        } catch (err) {
          logger.warn('[FileTree] Unwatch failed:', err);
        }
        unwatchRef.current = null;
      }
      if (debounceRef.current) {
        clearTimeout(debounceRef.current);
        debounceRef.current = null;
      }
    };
  }, [projectPath, loadRootEntries, reloadExpandedChildren]);

  /**
   * Load children for a directory (lazy loading)
   */
  const loadChildren = useCallback(
    async (parentPath: string) => {
      if (!projectPath) return;

      const fullPath = `${projectPath}/${parentPath}`;
      try {
        const items = isAbsolute
          ? await readDir(fullPath)
          : await readDir(fullPath, { baseDir: BaseDirectory.Home });
        const filtered = items.filter((item) => !shouldIgnore(item.name));
        setChildEntries((prev) => ({ ...prev, [parentPath]: filtered }));
      } catch (err) {
        logger.error(`[FileTree] Failed to load children for ${parentPath}:`, err);
      }
    },
    [projectPath, isAbsolute]
  );

  /**
   * Toggle folder expand/collapse state
   * Loads children on first expand (lazy loading)
   */
  const toggleExpand = useCallback(
    async (path: string) => {
      setExpandedPaths((prev) => {
        const next = new Set(prev);
        if (next.has(path)) {
          // Collapse
          next.delete(path);
        } else {
          // Expand
          next.add(path);
          // Load children if not already cached
          if (!childEntries[path]) {
            loadChildren(path);
          }
        }
        return next;
      });
    },
    [childEntries, loadChildren]
  );

  /**
   * Check if a path is expanded
   */
  const isExpanded = useCallback(
    (path: string) => expandedPaths.has(path),
    [expandedPaths]
  );

  return {
    entries,
    childEntries,
    isLoading,
    error,
    toggleExpand,
    isExpanded,
    expandedPaths,
  };
}
