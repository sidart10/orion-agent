/**
 * FileTree Component
 * Right Sidebar Phase 3: UI Components
 *
 * Renders a file tree with optional TanStack Virtual for large lists.
 * Uses useFileTree hook for data management.
 */

import { useRef, useCallback, useState, useEffect } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { getHomeDir, resolveTilde, isPathServiceReady } from '@/lib/path-service';
import { useFileTree } from '@/hooks/useFileTree';
import { FileTreeItem } from './FileTreeItem';
import { FileActionMenu, type FileActionTarget } from './FileActionMenu';
import type { DirEntry } from '@tauri-apps/plugin-fs';
import { revealInFinder } from '@/lib/ipc/filesystem';
import { logger } from '@/lib/logger';
import { getCanvasModeOrFallback, getExtension } from '@/lib/canvas';
import { useCanvasStore } from '@/stores/canvasStore';

export interface FileTreeProps {
  /** Project path to display */
  projectPath: string;
}

/**
 * Extended entry with path and depth for rendering
 */
interface FlatEntry extends DirEntry {
  path: string;
  depth: number;
  isExpanded?: boolean;
}

/**
 * Virtualization threshold - use virtual list for 100+ entries
 */
const VIRTUALIZATION_THRESHOLD = 100;

/**
 * Row height for virtualization (32px = h-8)
 */
const ROW_HEIGHT = 32;

/**
 * FileTree component
 *
 * Features:
 * - Loading, error, and empty states
 * - TanStack Virtual for large lists (100+ entries)
 * - Direct rendering for small lists
 * - Keyboard navigation (ArrowUp/Down, ArrowLeft/Right, Enter)
 * - File click opens in external app
 */
/**
 * Project crumb (mockup .pc): project name + 5px gold status dot.
 * Sits above the file tree inside the Files card.
 */
function ProjectCrumb({ projectPath }: { projectPath: string }) {
  const name =
    projectPath.replace(/[/\\]+$/, '').split(/[/\\]/).pop() || projectPath;
  return (
    <div
      data-testid="file-tree-project-crumb"
      className="flex items-center gap-[5px] px-[6px] py-1 mx-2 mb-1 bg-orion-bg-tertiary text-[10px] font-medium text-orion-fg-muted"
    >
      <span className="w-[5px] h-[5px] bg-orion-gold rounded-dot shrink-0" aria-hidden="true" />
      <span className="truncate" title={name}>{name}</span>
    </div>
  );
}

export function FileTree({ projectPath }: FileTreeProps) {
  const { entries, childEntries, isLoading, error, toggleExpand, expandedPaths } =
    useFileTree(projectPath);

  const containerRef = useRef<HTMLDivElement>(null);
  const [focusedIndex, setFocusedIndex] = useState(-1); // -1 = no item focused yet
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null); // Phase 8: Track active file
  const [menu, setMenu] = useState<{
    position: { x: number; y: number };
    target: FileActionTarget;
  } | null>(null);

  // Flatten entries with path and depth for rendering (includes children of expanded folders)
  const flatEntries = useFlattenEntries(entries, childEntries, projectPath, expandedPaths);

  // Virtualization setup
  const shouldVirtualize = flatEntries.length >= VIRTUALIZATION_THRESHOLD;

  const virtualizer = useVirtualizer({
    count: shouldVirtualize ? flatEntries.length : 0,
    getScrollElement: () => containerRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 5,
  });

  const openFile = useCanvasStore((s) => s.openFile);

  const resolveEntryAbsolutePath = useCallback((entry: FlatEntry): string | null => {
    if (entry.path.startsWith('/')) return entry.path;

    let basePath: string;
    if (projectPath.startsWith('/')) {
      basePath = projectPath;
    } else {
      if (!isPathServiceReady()) {
        logger.warn('[FileTree] Path service not ready, skipping file action');
        return null;
      }
      basePath = projectPath.startsWith('~/')
        ? resolveTilde(projectPath)
        : `${getHomeDir()}/${projectPath}`;
    }

    return `${basePath}/${entry.path}`;
  }, [projectPath]);

  // Handle file click - open in canvas if editable, otherwise open in external app
  const handleFileClick = useCallback(async (entry: FlatEntry) => {
    if (!entry.isDirectory) {
      try {
        const absolutePath = resolveEntryAbsolutePath(entry);
        if (!absolutePath) return;

        const ext = getExtension(entry.name ?? '');
        const mode = getCanvasModeOrFallback(ext);
        if (mode) {
          openFile(absolutePath, mode);
        } else {
          // Binary format (DIRECT_OPEN_EXTENSIONS) — open in system app
          await revealInFinder(absolutePath);
        }
      } catch (err) {
        logger.error('Failed to open file:', err);
      }
    }
  }, [resolveEntryAbsolutePath, openFile]);

  const handleEntryContextMenu = useCallback((entry: FlatEntry, event: React.MouseEvent) => {
    const absolutePath = resolveEntryAbsolutePath(entry);
    if (!absolutePath) return;

    setMenu({
      position: { x: event.clientX, y: event.clientY },
      target: {
        name: entry.name ?? absolutePath,
        path: absolutePath,
        relativePath: entry.path.startsWith('/') ? undefined : entry.path,
        kind: entry.isDirectory ? 'folder' : 'file',
      },
    });
  }, [resolveEntryAbsolutePath]);

  const handleMenuOpen = useCallback(async (target: FileActionTarget) => {
    if (target.kind === 'folder') {
      await revealInFinder(target.path);
      return;
    }

    const ext = getExtension(target.name);
    const mode = getCanvasModeOrFallback(ext);
    if (mode) {
      openFile(target.path, mode);
    } else {
      await revealInFinder(target.path);
    }
  }, [openFile]);

  // Handle entry click
  const handleEntryClick = useCallback(
    (entry: FlatEntry) => {
      if (entry.isDirectory) {
        toggleExpand(entry.path);
      } else {
        // Phase 8: Set active file before opening
        setActiveFilePath(entry.path);
        handleFileClick(entry);
      }
    },
    [toggleExpand, handleFileClick]
  );

  // Keyboard navigation
  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      const currentEntry = flatEntries[focusedIndex];

      switch (e.key) {
        case 'ArrowDown':
          e.preventDefault();
          if (focusedIndex < flatEntries.length - 1) {
            setFocusedIndex(focusedIndex + 1);
          }
          break;
        case 'ArrowUp':
          e.preventDefault();
          if (focusedIndex > 0) {
            setFocusedIndex(focusedIndex - 1);
          }
          break;
        case 'ArrowRight':
          e.preventDefault();
          if (currentEntry?.isDirectory) {
            toggleExpand(currentEntry.path);
          }
          break;
        case 'ArrowLeft':
          e.preventDefault();
          if (currentEntry?.isDirectory) {
            toggleExpand(currentEntry.path);
          }
          break;
        case 'Enter':
          e.preventDefault();
          if (currentEntry) {
            handleEntryClick(currentEntry);
          }
          break;
      }
    },
    [flatEntries, focusedIndex, toggleExpand, handleEntryClick]
  );

  // Focus management - focus item when focusedIndex changes
  useEffect(() => {
    if (focusedIndex >= 0 && containerRef.current) {
      const items = containerRef.current.querySelectorAll('[role="treeitem"]');
      const item = items[focusedIndex] as HTMLElement | undefined;
      item?.focus();
    }
  }, [focusedIndex]);

  // Handle focus events on tree - delegate to first item if tree container receives focus
  const handleTreeFocus = useCallback((e: React.FocusEvent) => {
    // If the tree container itself receives focus, delegate to first item
    if (e.target === containerRef.current && containerRef.current && flatEntries.length > 0) {
      const firstItem = containerRef.current.querySelector('[role="treeitem"]') as HTMLElement | null;
      if (firstItem) {
        firstItem.focus();
        setFocusedIndex(0);
      }
    } else {
      // Otherwise, update focusedIndex based on which item received focus
      const target = e.target as HTMLElement;
      if (target.getAttribute('role') === 'treeitem' && containerRef.current) {
        const items = Array.from(containerRef.current.querySelectorAll('[role="treeitem"]'));
        const index = items.indexOf(target);
        if (index >= 0) {
          setFocusedIndex(index);
        }
      }
    }
  }, [flatEntries.length]);

  // Loading state
  if (isLoading) {
    return (
      <div
        data-testid="file-tree-loading"
        className="flex items-center justify-center py-4"
      >
        <span className="text-sm text-orion-fg-muted">Loading...</span>
      </div>
    );
  }

  // Error state
  if (error) {
    return (
      <div
        data-testid="file-tree-error"
        className="text-sm text-orion-error py-4"
        role="alert"
      >
        {error}
        <div className="text-xs text-orion-fg-muted mt-1">{projectPath}</div>
      </div>
    );
  }

  // Empty state
  if (flatEntries.length === 0) {
    return (
      <div>
        <ProjectCrumb projectPath={projectPath} />
        <div className="px-3 text-[10.5px] text-orion-fg-subtle py-1">
          No files yet
        </div>
      </div>
    );
  }

  // Virtualized rendering for large lists
  if (shouldVirtualize) {
    const virtualItems = virtualizer.getVirtualItems();

    return (
      <div>
        <ProjectCrumb projectPath={projectPath} />
        <div
          ref={containerRef}
          role="tree"
          tabIndex={0}
          onKeyDown={handleKeyDown}
          onFocus={handleTreeFocus}
          className="overflow-auto h-full"
        >
          <div
            data-testid="virtual-container"
            style={{
              height: `${virtualizer.getTotalSize()}px`,
              width: '100%',
              position: 'relative',
            }}
          >
            {virtualItems.map((virtualRow) => {
              const entry = flatEntries[virtualRow.index];
              const isExpanded = expandedPaths.has(entry.path);

              return (
                <div
                  key={virtualRow.key}
                  style={{
                    position: 'absolute',
                    top: 0,
                    left: 0,
                    width: '100%',
                    height: `${virtualRow.size}px`,
                    transform: `translateY(${virtualRow.start}px)`,
                  }}
                >
                  <FileTreeItem
                    entry={entry}
                    depth={entry.depth}
                    isExpanded={isExpanded}
                    isActive={entry.path === activeFilePath}
                    onClick={() => handleEntryClick(entry)}
                    onContextMenu={(clickedEntry, event) =>
                      handleEntryContextMenu(clickedEntry as FlatEntry, event)
                    }
                  />
                </div>
              );
            })}
          </div>
        </div>
        <FileActionMenu
          target={menu?.target ?? null}
          position={menu?.position ?? null}
          onClose={() => setMenu(null)}
          onOpen={handleMenuOpen}
        />
      </div>
    );
  }

  // Direct rendering for small lists
  // First item gets tabIndex=0 to receive initial tab, keyboard events bubble to tree
  return (
    <div>
      <ProjectCrumb projectPath={projectPath} />
      <div
        ref={containerRef}
        role="tree"
        onKeyDown={handleKeyDown}
        onFocus={handleTreeFocus}
      >
        {flatEntries.map((entry, index) => {
          const isExpanded = expandedPaths.has(entry.path);
          // Roving tabindex: focused item has tabIndex=0, or first item if nothing focused
          const itemTabIndex = index === focusedIndex || (focusedIndex < 0 && index === 0) ? 0 : -1;

          return (
            <FileTreeItem
              key={entry.path}
              entry={entry}
              depth={entry.depth}
              isExpanded={isExpanded}
              isActive={entry.path === activeFilePath}
              onClick={() => handleEntryClick(entry)}
              onContextMenu={(clickedEntry, event) =>
                handleEntryContextMenu(clickedEntry as FlatEntry, event)
              }
              tabIndex={itemTabIndex}
            />
          );
        })}
      </div>
      <FileActionMenu
        target={menu?.target ?? null}
        position={menu?.position ?? null}
        onClose={() => setMenu(null)}
        onOpen={handleMenuOpen}
      />
    </div>
  );
}

/**
 * Hook to flatten tree entries with path and depth
 * Recursively includes children of expanded folders
 *
 * @param entries - Top-level entries from useFileTree
 * @param childEntries - Map of path -> children from useFileTree (lazy loaded)
 * @param basePath - Base project path
 * @param expandedPaths - Set of expanded folder paths
 */
function useFlattenEntries(
  entries: DirEntry[],
  childEntries: Record<string, DirEntry[]> | undefined,
  basePath: string,
  expandedPaths: Set<string>
): FlatEntry[] {
  const result: FlatEntry[] = [];
  const safeChildEntries = childEntries ?? {};

  // Recursive helper to flatten entries at a given depth
  function flattenLevel(items: DirEntry[], parentPath: string, depth: number) {
    // Sort: folders first, then alphabetically
    const sorted = [...items].sort((a, b) => {
      if (a.isDirectory && !b.isDirectory) return -1;
      if (!a.isDirectory && b.isDirectory) return 1;
      return (a.name ?? '').localeCompare(b.name ?? '');
    });

    for (const entry of sorted) {
      // Check if entry already has path/depth (e.g., from mock or pre-flattened data)
      const existingEntry = entry as FlatEntry;
      // Use relative paths (relative to project) for consistency with useFileTree
      const path = existingEntry.path ?? (parentPath ? `${parentPath}/${entry.name}` : entry.name ?? '');
      const isExpanded = expandedPaths.has(path);

      result.push({
        ...entry,
        path,
        depth: existingEntry.depth ?? depth,
        isExpanded,
      });

      // If folder is expanded, include its children
      if (entry.isDirectory && isExpanded) {
        // path is already relative (e.g., 'final' or 'final/subfolder'), matches childEntries keys
        const children = safeChildEntries[path] ?? safeChildEntries[entry.name ?? ''] ?? [];

        if (children.length > 0) {
          flattenLevel(children, path, depth + 1);
        }
      }
    }
  }

  // Start with empty parentPath so paths are relative (e.g., 'final' not 'Orion/Projects/proj/final')
  flattenLevel(entries, '', 0);
  return result;
}
