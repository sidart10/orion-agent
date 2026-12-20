/**
 * FileTree Component Tests
 * Right Sidebar Phase 3: UI Components
 *
 * Test IDs: SIDEBAR-P3-TREE-001 through SIDEBAR-P3-TREE-018
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { invoke } from '@tauri-apps/api/core';
import type { DirEntry } from '@tauri-apps/plugin-fs';

// =============================================================================
// Mocks - Must be before imports that use these modules
// =============================================================================

// Mock useFileTree hook
const mockUseFileTree = vi.fn();
vi.mock('@/hooks/useFileTree', () => ({
  useFileTree: (path: string) => mockUseFileTree(path),
}));

// Mock opener for file opening
const mockOpen = vi.fn();
vi.mock('@tauri-apps/plugin-opener', () => ({
  openPath: (path: string) => mockOpen(path),
}));

// Mock path service for getHomeDir, resolveTilde, and isPathServiceReady
vi.mock('@/lib/path-service', () => ({
  getHomeDir: vi.fn().mockReturnValue('/Users/test'),
  resolveVaultPath: vi.fn((path: string) => path),
  resolveTilde: vi.fn((path: string) => {
    if (path.startsWith('~/')) return `/Users/test/${path.slice(2)}`;
    return path;
  }),
  isPathServiceReady: vi.fn().mockReturnValue(true),
}));

// Mock TanStack Virtual for virtualization tests - will be installed later
const mockUseVirtualizer = vi.fn(
  (
    _config?: any,
  ): {
    getVirtualItems: () => any[];
    getTotalSize: () => number;
    measureElement: ReturnType<typeof vi.fn>;
  } => ({
    getVirtualItems: () => [],
    getTotalSize: () => 0,
    measureElement: vi.fn(),
  }),
);
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (config: unknown) => mockUseVirtualizer(config),
}));

// Import component after mocks
import { FileTree } from '@/components/context/FileTree';
import { createFileEntry, createFolderEntry } from '../../../fixtures/fileTree';

// =============================================================================
// Test Helpers
// =============================================================================

interface FileTreeEntry extends DirEntry {
  path: string;
  depth: number;
  isExpanded?: boolean;
  children?: FileTreeEntry[];
}

interface UseFileTreeReturn {
  entries: FileTreeEntry[];
  isLoading: boolean;
  error: string | null;
  toggleExpand: (path: string) => void;
  expandedPaths: Set<string>;
}

function mockFileTreeHook(state: Partial<UseFileTreeReturn>) {
  const defaultState: UseFileTreeReturn = {
    entries: [],
    isLoading: false,
    error: null,
    toggleExpand: vi.fn(),
    expandedPaths: new Set(),
    ...state,
  };
  mockUseFileTree.mockReturnValue(defaultState);
  return defaultState;
}

function createFlatEntry(
  name: string,
  isDirectory: boolean,
  path: string,
  depth: number,
): FileTreeEntry {
  return {
    name,
    isDirectory,
    isFile: !isDirectory,
    isSymlink: false,
    path,
    depth,
  };
}

function createMockEntries(): FileTreeEntry[] {
  return [
    createFlatEntry('src', true, '/project/src', 0),
    createFlatEntry('tests', true, '/project/tests', 0),
    createFlatEntry('package.json', false, '/project/package.json', 0),
    createFlatEntry('README.md', false, '/project/README.md', 0),
    createFlatEntry('tsconfig.json', false, '/project/tsconfig.json', 0),
  ];
}

// =============================================================================
// Test Suite: Rendering Basic Structure
// =============================================================================

describe('FileTree Component', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(invoke).mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    mockUseVirtualizer.mockReturnValue({
      getVirtualItems: () => [],
      getTotalSize: () => 0,
      measureElement: vi.fn(),
    });
  });

  describe('Rendering Basic Structure', () => {
    it('SIDEBAR-P3-TREE-001: should render file tree container with role', () => {
      mockFileTreeHook({
        entries: createMockEntries(),
      });

      render(<FileTree projectPath="/project" />);

      const tree = screen.getByRole('tree');
      expect(tree).toBeInTheDocument();
    });

    it('SIDEBAR-P3-TREE-002: should render each entry as FileTreeItem', () => {
      const entries = createMockEntries();
      mockFileTreeHook({ entries });

      render(<FileTree projectPath="/project" />);

      // Should have 5 tree items
      const treeItems = screen.getAllByRole('treeitem');
      expect(treeItems).toHaveLength(5);
    });

    it('SIDEBAR-P3-TREE-003: should display correct icons for files and folders', () => {
      const entries = createMockEntries();
      mockFileTreeHook({ entries });

      render(<FileTree projectPath="/project" />);

      // Folders should have folder icons
      const folderIcons = screen.getAllByTestId('folder-icon');
      expect(folderIcons).toHaveLength(2); // src and tests

      // Files should have file icons
      const fileIcons = screen.getAllByTestId('file-icon');
      expect(fileIcons).toHaveLength(3); // package.json, README.md, tsconfig.json
    });
  });

  // =============================================================================
  // Test Suite: Loading State
  // =============================================================================

  describe('Loading State', () => {
    it('SIDEBAR-P3-TREE-004: should show loading spinner while loading', () => {
      mockFileTreeHook({
        isLoading: true,
        entries: [],
      });

      render(<FileTree projectPath="/project" />);

      // Should show loading indicator
      const loading = screen.getByTestId('file-tree-loading');
      expect(loading).toBeInTheDocument();
    });

    it('SIDEBAR-P3-TREE-005: should hide spinner after load completes', () => {
      mockFileTreeHook({
        isLoading: false,
        entries: createMockEntries(),
      });

      render(<FileTree projectPath="/project" />);

      // Should NOT show loading indicator
      const loading = screen.queryByTestId('file-tree-loading');
      expect(loading).not.toBeInTheDocument();

      // Should show entries
      expect(screen.getAllByRole('treeitem')).toHaveLength(5);
    });
  });

  // =============================================================================
  // Test Suite: Error State
  // =============================================================================

  describe('Error State', () => {
    it('SIDEBAR-P3-TREE-006: should display error message when error', () => {
      mockFileTreeHook({
        error: 'Project folder not found',
        entries: [],
      });

      render(<FileTree projectPath="/project" />);

      expect(screen.getByText(/project folder not found/i)).toBeInTheDocument();
    });

    it('SIDEBAR-P3-TREE-007: should show path in error message', () => {
      mockFileTreeHook({
        error: 'Failed to read directory: /project/invalid',
        entries: [],
      });

      render(<FileTree projectPath="/project/invalid" />);

      // Error message should include path info
      const errorContainer = screen.getByTestId('file-tree-error');
      expect(errorContainer).toBeInTheDocument();
      expect(errorContainer.textContent).toContain('/project/invalid');
    });
  });

  // =============================================================================
  // Test Suite: Empty State
  // =============================================================================

  describe('Empty State', () => {
    it('SIDEBAR-P3-TREE-008: should show "No files" message for empty directory', () => {
      mockFileTreeHook({
        entries: [],
        isLoading: false,
        error: null,
      });

      render(<FileTree projectPath="/project" />);

      expect(screen.getByText(/no files yet/i)).toBeInTheDocument();
    });
  });

  // =============================================================================
  // Test Suite: Expand/Collapse
  // =============================================================================

  describe('Expand/Collapse', () => {
    it('SIDEBAR-P3-TREE-009: should expand folder on click', async () => {
      const user = userEvent.setup();
      const toggleExpand = vi.fn();
      const entries = createMockEntries();
      mockFileTreeHook({ entries, toggleExpand });

      render(<FileTree projectPath="/project" />);

      // Click on the src folder
      const srcItem = screen.getByText('src').closest('[role="treeitem"]');
      expect(srcItem).toBeInTheDocument();
      await user.click(srcItem!);

      expect(toggleExpand).toHaveBeenCalledWith('/project/src');
    });

    it('SIDEBAR-P3-TREE-010: should show children when folder expanded', () => {
      const entriesWithChildren: FileTreeEntry[] = [
        { ...createFlatEntry('src', true, '/project/src', 0), isExpanded: true },
        createFlatEntry('components', true, '/project/src/components', 1),
        createFlatEntry('index.ts', false, '/project/src/index.ts', 1),
      ];

      mockFileTreeHook({
        entries: entriesWithChildren,
        expandedPaths: new Set(['/project/src']),
      });

      render(<FileTree projectPath="/project" />);

      // Should show src and its children
      expect(screen.getByText('src')).toBeInTheDocument();
      expect(screen.getByText('components')).toBeInTheDocument();
      expect(screen.getByText('index.ts')).toBeInTheDocument();

      // Children should be indented (depth 1 = 28px marginLeft)
      const indexItem = screen.getByText('index.ts').closest('[role="treeitem"]');
      expect(indexItem).toHaveStyle({ marginLeft: '28px' });
    });

    it('SIDEBAR-P3-TREE-011: should hide children when folder collapsed', async () => {
      const user = userEvent.setup();
      const toggleExpand = vi.fn();

      // Start with expanded folder
      const expandedEntries: FileTreeEntry[] = [
        { ...createFlatEntry('src', true, '/project/src', 0), isExpanded: true },
        createFlatEntry('index.ts', false, '/project/src/index.ts', 1),
      ];

      mockFileTreeHook({
        entries: expandedEntries,
        toggleExpand,
        expandedPaths: new Set(['/project/src']),
      });

      render(<FileTree projectPath="/project" />);

      // Verify children are visible initially
      expect(screen.getByText('index.ts')).toBeInTheDocument();

      // Click to collapse
      const srcItem = screen.getByText('src').closest('[role="treeitem"]');
      await user.click(srcItem!);

      expect(toggleExpand).toHaveBeenCalledWith('/project/src');
    });
  });

  // =============================================================================
  // Test Suite: File Click Handling
  // =============================================================================

  describe('File Click Handling', () => {
    it('SIDEBAR-P3-TREE-012: should open non-editable file in external app on click', async () => {
      const user = userEvent.setup();
      // Use a non-canvas-editable extension so it falls through to shell:open
      // Note: .pdf is now canvas-editable (Phase 3), so use .docx instead
      const entries: FileTreeEntry[] = [createFlatEntry('report.docx', false, 'report.docx', 0)];
      mockFileTreeHook({ entries });

      render(<FileTree projectPath="Orion/Projects/test" />);

      const fileItem = screen.getByText('report.docx').closest('[role="treeitem"]');
      await user.click(fileItem!);

      // DOCX is not canvas-editable, so it should open through the native Finder IPC.
      expect(invoke).toHaveBeenCalledWith('reveal_in_finder', {
        path: '/Users/test/Orion/Projects/test/report.docx',
      });
    });

    it('SIDEBAR-P3-TREE-012b: should open canvas-editable file in canvas instead of external app', async () => {
      const user = userEvent.setup();
      const entries: FileTreeEntry[] = [createFlatEntry('README.md', false, 'README.md', 0)];
      mockFileTreeHook({ entries });

      render(<FileTree projectPath="Orion/Projects/test" />);

      const fileItem = screen.getByText('README.md').closest('[role="treeitem"]');
      await user.click(fileItem!);

      // .md is canvas-editable, so openPath should NOT be called
      expect(mockOpen).not.toHaveBeenCalled();

      // Canvas store should have the file open
      const { useCanvasStore } = await import('@/stores/canvasStore');
      const state = useCanvasStore.getState();
      expect(state.isCanvasOpen).toBe(true);
      expect(state.mode).toBe('document');
      expect(state.activeFile?.filePath).toBe('/Users/test/Orion/Projects/test/README.md');
    });

    it('SIDEBAR-P3-TREE-013: should handle file open error gracefully', async () => {
      const user = userEvent.setup();
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      // Use a non-editable file so it attempts native Finder open (which we mock to fail)
      // Note: .pdf is now canvas-editable (Phase 3), so use .docx instead
      vi.mocked(invoke).mockRejectedValueOnce(new Error('Failed to open'));

      const entries: FileTreeEntry[] = [createFlatEntry('broken.docx', false, 'broken.docx', 0)];
      mockFileTreeHook({ entries });

      render(<FileTree projectPath="Orion/Projects/test" />);

      const fileItem = screen.getByText('broken.docx').closest('[role="treeitem"]');

      // Should not throw
      await expect(user.click(fileItem!)).resolves.not.toThrow();

      // Should log error
      await waitFor(() => {
        expect(consoleErrorSpy).toHaveBeenCalled();
      });

      consoleErrorSpy.mockRestore();
    });

    it('SIDEBAR-P3-TREE-024: should open Orion context menu on file right-click', async () => {
      const entries: FileTreeEntry[] = [
        createFlatEntry('report.docx', false, 'docs/report.docx', 0),
      ];
      mockFileTreeHook({ entries });

      render(<FileTree projectPath="Orion/Projects/test" />);

      const fileItem = screen.getByText('report.docx').closest('[role="treeitem"]')!;
      expect(fireEvent.contextMenu(fileItem, { clientX: 80, clientY: 96 })).toBe(false);

      const menu = await screen.findByTestId('file-action-menu');
      expect(within(menu).getByText('Open')).toBeInTheDocument();
      expect(within(menu).getByText('Show in Finder')).toBeInTheDocument();
      expect(within(menu).getByText('Copy path')).toBeInTheDocument();
      expect(within(menu).getByText('Copy relative path')).toBeInTheDocument();

      fireEvent.click(within(menu).getByText('Copy relative path'));
      await waitFor(() => {
        expect(navigator.clipboard.writeText).toHaveBeenCalledWith('docs/report.docx');
      });
    });

    it('SIDEBAR-P3-TREE-025: should use native Finder IPC from context menu reveal', async () => {
      const entries: FileTreeEntry[] = [
        createFlatEntry('report.docx', false, 'docs/report.docx', 0),
      ];
      mockFileTreeHook({ entries });

      render(<FileTree projectPath="Orion/Projects/test" />);

      const fileItem = screen.getByText('report.docx').closest('[role="treeitem"]')!;
      fireEvent.contextMenu(fileItem, { clientX: 80, clientY: 96 });
      const menu = await screen.findByTestId('file-action-menu');

      fireEvent.click(within(menu).getByText('Show in Finder'));

      await waitFor(() => {
        expect(invoke).toHaveBeenCalledWith('reveal_in_finder', {
          path: '/Users/test/Orion/Projects/test/docs',
        });
      });
    });
  });

  // =============================================================================
  // Test Suite: Virtualization
  // =============================================================================

  describe('Virtualization', () => {
    it('SIDEBAR-P3-TREE-014: should use virtualization for large lists', () => {
      // Create 150 mock entries
      const largeEntries: FileTreeEntry[] = Array.from({ length: 150 }, (_, i) =>
        createFlatEntry(`file-${i}.ts`, false, `/project/file-${i}.ts`, 0),
      );

      mockFileTreeHook({ entries: largeEntries });

      // Mock useVirtualizer to verify it's called with large list
      mockUseVirtualizer.mockImplementation((config: { count: number }) => {
        // Verify it's called with the right count
        expect(config.count).toBe(150);
        return {
          getVirtualItems: () =>
            largeEntries.slice(0, 20).map((entry, i) => ({
              index: i,
              key: i,
              start: i * 32,
              size: 32,
            })),
          getTotalSize: () => 150 * 32,
          measureElement: vi.fn(),
        };
      });

      render(<FileTree projectPath="/project" />);

      // Should have virtualized container
      const virtualContainer = screen.getByTestId('virtual-container');
      expect(virtualContainer).toBeInTheDocument();
    });

    it('SIDEBAR-P3-TREE-015: should NOT virtualize small lists', () => {
      const smallEntries: FileTreeEntry[] = Array.from({ length: 20 }, (_, i) =>
        createFlatEntry(`file-${i}.ts`, false, `/project/file-${i}.ts`, 0),
      );

      mockFileTreeHook({ entries: smallEntries });

      render(<FileTree projectPath="/project" />);

      // Should NOT use virtualized container for small lists
      const virtualContainer = screen.queryByTestId('virtual-container');
      expect(virtualContainer).not.toBeInTheDocument();

      // Should render all items directly
      expect(screen.getAllByRole('treeitem')).toHaveLength(20);
    });

    it('SIDEBAR-P3-TREE-016: should have correct row height for virtualization', () => {
      const entries = createMockEntries();
      mockFileTreeHook({ entries });

      render(<FileTree projectPath="/project" />);

      // Each tree item should have 32px height
      const firstItem = screen.getAllByRole('treeitem')[0];
      expect(firstItem).toHaveClass('h-7'); // h-7 = 28px (design spec)
    });
  });

  // =============================================================================
  // Test Suite: Accessibility
  // =============================================================================

  // =============================================================================
  // Test Suite: Active File State
  // =============================================================================

  describe('Active File State', () => {
    it('SIDEBAR-P3-TREE-019: should track active file when file is clicked', async () => {
      const user = userEvent.setup();
      const entries: FileTreeEntry[] = [
        createFlatEntry('README.md', false, '/project/README.md', 0),
        createFlatEntry('index.ts', false, '/project/index.ts', 0),
      ];
      mockFileTreeHook({ entries });

      render(<FileTree projectPath="/project" />);

      // Click on README.md
      const readmeItem = screen.getByText('README.md').closest('[role="treeitem"]');
      await user.click(readmeItem!);

      // README should now have aria-selected=true
      expect(readmeItem).toHaveAttribute('aria-selected', 'true');

      // index.ts should not be selected
      const indexItem = screen.getByText('index.ts').closest('[role="treeitem"]');
      expect(indexItem).toHaveAttribute('aria-selected', 'false');
    });

    it('SIDEBAR-P3-TREE-020: should change active file when different file is clicked', async () => {
      const user = userEvent.setup();
      const entries: FileTreeEntry[] = [
        createFlatEntry('file1.ts', false, '/project/file1.ts', 0),
        createFlatEntry('file2.ts', false, '/project/file2.ts', 0),
      ];
      mockFileTreeHook({ entries });

      render(<FileTree projectPath="/project" />);

      // Click file1
      const file1Item = screen.getByText('file1.ts').closest('[role="treeitem"]');
      await user.click(file1Item!);
      expect(file1Item).toHaveAttribute('aria-selected', 'true');

      // Click file2
      const file2Item = screen.getByText('file2.ts').closest('[role="treeitem"]');
      await user.click(file2Item!);
      expect(file2Item).toHaveAttribute('aria-selected', 'true');

      // file1 should no longer be selected
      expect(file1Item).toHaveAttribute('aria-selected', 'false');
    });

    it('SIDEBAR-P3-TREE-021: should NOT set folders as active when clicked', async () => {
      const user = userEvent.setup();
      const toggleExpand = vi.fn();
      const entries: FileTreeEntry[] = [
        createFlatEntry('src', true, '/project/src', 0),
        createFlatEntry('README.md', false, '/project/README.md', 0),
      ];
      mockFileTreeHook({ entries, toggleExpand });

      render(<FileTree projectPath="/project" />);

      // Click on folder (should toggle expand, not set active)
      const folderItem = screen.getByText('src').closest('[role="treeitem"]');
      await user.click(folderItem!);

      // Folder should not have aria-selected (or have false)
      expect(folderItem).toHaveAttribute('aria-selected', 'false');

      // toggleExpand should be called
      expect(toggleExpand).toHaveBeenCalledWith('/project/src');
    });

    it('SIDEBAR-P3-TREE-022: should show active indicator only on active file', async () => {
      const user = userEvent.setup();
      const entries: FileTreeEntry[] = [
        createFlatEntry('active.md', false, '/project/active.md', 0),
        createFlatEntry('inactive.md', false, '/project/inactive.md', 0),
      ];
      mockFileTreeHook({ entries });

      render(<FileTree projectPath="/project" />);

      // Click on active.md
      const activeItem = screen.getByText('active.md').closest('[role="treeitem"]');
      await user.click(activeItem!);

      // Should have exactly one active indicator
      const indicators = screen.getAllByTestId('active-indicator');
      expect(indicators).toHaveLength(1);
    });

    it('SIDEBAR-P3-TREE-023: should have no active file initially', () => {
      const entries: FileTreeEntry[] = [createFlatEntry('file.ts', false, '/project/file.ts', 0)];
      mockFileTreeHook({ entries });

      render(<FileTree projectPath="/project" />);

      // No file should be active initially
      const indicator = screen.queryByTestId('active-indicator');
      expect(indicator).not.toBeInTheDocument();

      // All items should have aria-selected=false
      const items = screen.getAllByRole('treeitem');
      items.forEach((item) => {
        expect(item).toHaveAttribute('aria-selected', 'false');
      });
    });
  });

  describe('Accessibility', () => {
    it('SIDEBAR-P3-TREE-017: should have proper tree ARIA attributes', () => {
      const entries = createMockEntries();
      mockFileTreeHook({ entries });

      render(<FileTree projectPath="/project" />);

      // Container should have role="tree"
      const tree = screen.getByRole('tree');
      expect(tree).toBeInTheDocument();

      // Items should have role="treeitem"
      const treeItems = screen.getAllByRole('treeitem');
      expect(treeItems.length).toBeGreaterThan(0);
    });

    it('SIDEBAR-P3-TREE-018: should support keyboard navigation', async () => {
      const user = userEvent.setup();
      const toggleExpand = vi.fn();
      const entries = createMockEntries();
      mockFileTreeHook({ entries, toggleExpand });

      render(<FileTree projectPath="/project" />);

      // Tab into the tree
      await user.tab();

      // First item should be focused
      const firstItem = screen.getAllByRole('treeitem')[0];
      expect(firstItem).toHaveFocus();

      // Arrow down to next item
      await user.keyboard('{ArrowDown}');
      const secondItem = screen.getAllByRole('treeitem')[1];
      expect(secondItem).toHaveFocus();

      // Arrow right should expand folder (if on a folder)
      await user.keyboard('{ArrowUp}'); // Back to first (src folder)
      await user.keyboard('{ArrowRight}');
      expect(toggleExpand).toHaveBeenCalledWith('/project/src');

      // Arrow left should collapse folder
      await user.keyboard('{ArrowLeft}');
      expect(toggleExpand).toHaveBeenCalledTimes(2);
    });
  });
});
