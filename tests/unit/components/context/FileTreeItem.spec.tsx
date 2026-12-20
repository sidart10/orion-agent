/**
 * FileTreeItem Component Tests
 * Right Sidebar Phase 3: UI Components
 *
 * Test IDs: SIDEBAR-P3-ITEM-001 through SIDEBAR-P3-ITEM-020
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FileTreeItem } from '@/components/context/FileTreeItem';
import { createFileEntry, createFolderEntry } from '../../../fixtures/fileTree';
import type { DirEntry } from '@tauri-apps/plugin-fs';

// =============================================================================
// Test Types
// =============================================================================

interface FileTreeItemProps {
  entry: DirEntry;
  depth?: number;
  isExpanded?: boolean;
  onClick?: (entry: DirEntry) => void;
  onToggleExpand?: (entry: DirEntry) => void;
}

// =============================================================================
// Test Suite: Rendering
// =============================================================================

describe('FileTreeItem Component', () => {
  describe('Rendering', () => {
    it('SIDEBAR-P3-ITEM-001: should render file with file icon', () => {
      const fileEntry = createFileEntry('index.ts');
      render(<FileTreeItem entry={fileEntry} />);

      // Should have FileText icon or equivalent
      const fileIcon = screen.getByTestId('file-icon');
      expect(fileIcon).toBeInTheDocument();
    });

    it('SIDEBAR-P3-ITEM-002: should render folder with folder icon', () => {
      const folderEntry = createFolderEntry('src');
      render(<FileTreeItem entry={folderEntry} />);

      // Should have Folder icon
      const folderIcon = screen.getByTestId('folder-icon');
      expect(folderIcon).toBeInTheDocument();
    });

    it('SIDEBAR-P3-ITEM-003: should display entry name', () => {
      const fileEntry = createFileEntry('index.ts');
      render(<FileTreeItem entry={fileEntry} />);

      expect(screen.getByText('index.ts')).toBeInTheDocument();
    });

    it('SIDEBAR-P3-ITEM-004: should apply muted color to folder icons (design spec)', () => {
      const folderEntry = createFolderEntry('src');
      render(<FileTreeItem entry={folderEntry} />);

      // Design spec: folder icons use muted color, not gold
      const folderIcon = screen.getByTestId('folder-icon');
      expect(folderIcon).toHaveClass('text-orion-fg-muted');
    });

    it('SIDEBAR-P3-ITEM-005: should apply muted color to file icons', () => {
      const fileEntry = createFileEntry('README.md');
      render(<FileTreeItem entry={fileEntry} />);

      const fileIcon = screen.getByTestId('file-icon');
      expect(fileIcon).toHaveClass('text-orion-fg-muted');
    });
  });

  // =============================================================================
  // Test Suite: Expand/Collapse Chevron
  // =============================================================================

  describe('Expand/Collapse Chevron', () => {
    it('SIDEBAR-P3-ITEM-006: should show chevron for folders', () => {
      const folderEntry = createFolderEntry('components');
      render(<FileTreeItem entry={folderEntry} />);

      const chevron = screen.getByTestId('expand-chevron');
      expect(chevron).toBeInTheDocument();
    });

    it('SIDEBAR-P3-ITEM-007: should rotate chevron -90deg when collapsed', () => {
      const folderEntry = createFolderEntry('components');
      render(<FileTreeItem entry={folderEntry} isExpanded={false} />);

      const chevron = screen.getByTestId('expand-chevron');
      // ChevronDown rotated -90deg to point right when collapsed
      expect(chevron).toHaveClass('-rotate-90');
    });

    it('SIDEBAR-P3-ITEM-008: should show ChevronDown (no rotation) when expanded', () => {
      const folderEntry = createFolderEntry('components');
      render(<FileTreeItem entry={folderEntry} isExpanded={true} />);

      const chevron = screen.getByTestId('expand-chevron');
      // ChevronDown points down naturally when expanded (no rotation class)
      expect(chevron).not.toHaveClass('-rotate-90');
    });

    it('SIDEBAR-P3-ITEM-009: should NOT show chevron for files', () => {
      const fileEntry = createFileEntry('package.json');
      render(<FileTreeItem entry={fileEntry} />);

      const chevron = screen.queryByTestId('expand-chevron');
      expect(chevron).not.toBeInTheDocument();
    });
  });

  // =============================================================================
  // Test Suite: Indentation
  // =============================================================================

  describe('Indentation', () => {
    it('SIDEBAR-P3-ITEM-010: should apply marginLeft based on depth', () => {
      const fileEntry = createFileEntry('Button.tsx');
      render(<FileTreeItem entry={fileEntry} depth={2} />);

      const item = screen.getByRole('treeitem');
      // Depth 2 should have margin-left of 56px (depth * 28px)
      expect(item).toHaveStyle({ marginLeft: '56px' });
    });

    it('SIDEBAR-P3-ITEM-011: should have no margin at root level', () => {
      const fileEntry = createFileEntry('tsconfig.json');
      render(<FileTreeItem entry={fileEntry} depth={0} />);

      const item = screen.getByRole('treeitem');
      expect(item).toHaveStyle({ marginLeft: '0px' });
    });

    it('SIDEBAR-P3-ITEM-012: should show nested border indicator', () => {
      const fileEntry = createFileEntry('hooks.ts');
      render(<FileTreeItem entry={fileEntry} depth={1} />);

      const item = screen.getByRole('treeitem');
      // Nested items should have a left border (design spec: border-orion-border)
      expect(item).toHaveClass('border-l');
      expect(item).toHaveClass('border-orion-border');
    });
  });

  // =============================================================================
  // Test Suite: Click Handling
  // =============================================================================

  describe('Click Handling', () => {
    it('SIDEBAR-P3-ITEM-013: should call onClick with entry data', async () => {
      const user = userEvent.setup();
      const onClick = vi.fn();
      const fileEntry = createFileEntry('main.ts');
      render(<FileTreeItem entry={fileEntry} onClick={onClick} />);

      const item = screen.getByRole('treeitem');
      await user.click(item);

      expect(onClick).toHaveBeenCalledTimes(1);
      expect(onClick).toHaveBeenCalledWith(fileEntry);
    });

    it('SIDEBAR-P3-ITEM-014: should have hover state', () => {
      const fileEntry = createFileEntry('styles.css');
      render(<FileTreeItem entry={fileEntry} />);

      const item = screen.getByRole('treeitem');
      // Should have hover class for visual feedback (design spec: surface bg on hover)
      expect(item).toHaveClass('hover:bg-orion-surface');
    });

    it('SIDEBAR-P3-ITEM-015: should have cursor pointer', () => {
      const fileEntry = createFileEntry('app.tsx');
      render(<FileTreeItem entry={fileEntry} />);

      const item = screen.getByRole('treeitem');
      expect(item).toHaveClass('cursor-pointer');
    });
  });

  // =============================================================================
  // Test Suite: Accessibility
  // =============================================================================

  describe('Accessibility', () => {
    it('SIDEBAR-P3-ITEM-016: should have role="treeitem"', () => {
      const fileEntry = createFileEntry('utils.ts');
      render(<FileTreeItem entry={fileEntry} />);

      const item = screen.getByRole('treeitem');
      expect(item).toBeInTheDocument();
    });

    it('SIDEBAR-P3-ITEM-017: should have aria-expanded for folders', () => {
      const folderEntry = createFolderEntry('lib');
      render(<FileTreeItem entry={folderEntry} isExpanded={false} />);

      const item = screen.getByRole('treeitem');
      expect(item).toHaveAttribute('aria-expanded', 'false');
    });

    it('SIDEBAR-P3-ITEM-017b: should set aria-expanded=true when folder is expanded', () => {
      const folderEntry = createFolderEntry('lib');
      render(<FileTreeItem entry={folderEntry} isExpanded={true} />);

      const item = screen.getByRole('treeitem');
      expect(item).toHaveAttribute('aria-expanded', 'true');
    });

    it('SIDEBAR-P3-ITEM-017c: should NOT have aria-expanded for files', () => {
      const fileEntry = createFileEntry('config.ts');
      render(<FileTreeItem entry={fileEntry} />);

      const item = screen.getByRole('treeitem');
      expect(item).not.toHaveAttribute('aria-expanded');
    });

    it('SIDEBAR-P3-ITEM-018: should be focusable', () => {
      const fileEntry = createFileEntry('types.ts');
      render(<FileTreeItem entry={fileEntry} />);

      const item = screen.getByRole('treeitem');
      // Should have tabindex="0" or be a native button
      expect(item).toHaveAttribute('tabindex', '0');
    });
  });

  // =============================================================================
  // Test Suite: Edge Cases
  // =============================================================================

  // =============================================================================
  // Test Suite: Active File Indicator
  // =============================================================================

  describe('Active File Indicator', () => {
    it('SIDEBAR-P3-ITEM-021: should NOT show active indicator by default', () => {
      const fileEntry = createFileEntry('index.ts');
      render(<FileTreeItem entry={fileEntry} />);

      const indicator = screen.queryByTestId('active-indicator');
      expect(indicator).not.toBeInTheDocument();
    });

    it('SIDEBAR-P3-ITEM-022: should show gold dot indicator when isActive=true', () => {
      const fileEntry = createFileEntry('competitive-analysis.md');
      render(<FileTreeItem entry={fileEntry} isActive={true} />);

      const indicator = screen.getByTestId('active-indicator');
      expect(indicator).toBeInTheDocument();
      expect(indicator).toHaveClass('bg-orion-gold');
    });

    it('SIDEBAR-P3-ITEM-023: should highlight background when active', () => {
      const fileEntry = createFileEntry('active-file.ts');
      render(<FileTreeItem entry={fileEntry} isActive={true} />);

      const item = screen.getByRole('treeitem');
      expect(item).toHaveClass('bg-orion-surface');
    });

    it('SIDEBAR-P3-ITEM-024: should NOT highlight background when not active', () => {
      const fileEntry = createFileEntry('inactive-file.ts');
      render(<FileTreeItem entry={fileEntry} isActive={false} />);

      const item = screen.getByRole('treeitem');
      expect(item).not.toHaveClass('bg-orion-surface');
    });

    it('SIDEBAR-P3-ITEM-025: should apply gold color to file icon when active', () => {
      const fileEntry = createFileEntry('active-file.md');
      render(<FileTreeItem entry={fileEntry} isActive={true} />);

      const fileIcon = screen.getByTestId('file-icon');
      expect(fileIcon).toHaveClass('text-orion-gold');
    });

    it('SIDEBAR-P3-ITEM-026: should keep muted color for file icon when not active', () => {
      const fileEntry = createFileEntry('inactive-file.md');
      render(<FileTreeItem entry={fileEntry} isActive={false} />);

      const fileIcon = screen.getByTestId('file-icon');
      expect(fileIcon).toHaveClass('text-orion-fg-muted');
    });

    it('SIDEBAR-P3-ITEM-027: should have aria-selected=true when active', () => {
      const fileEntry = createFileEntry('selected-file.ts');
      render(<FileTreeItem entry={fileEntry} isActive={true} />);

      const item = screen.getByRole('treeitem');
      expect(item).toHaveAttribute('aria-selected', 'true');
    });

    it('SIDEBAR-P3-ITEM-028: should have aria-selected=false when not active', () => {
      const fileEntry = createFileEntry('unselected-file.ts');
      render(<FileTreeItem entry={fileEntry} isActive={false} />);

      const item = screen.getByRole('treeitem');
      expect(item).toHaveAttribute('aria-selected', 'false');
    });

    it('SIDEBAR-P3-ITEM-029: should NOT show active indicator for folders (even if isActive)', () => {
      const folderEntry = createFolderEntry('research');
      render(<FileTreeItem entry={folderEntry} isActive={true} />);

      // Folders should not have active indicator (files only)
      const indicator = screen.queryByTestId('active-indicator');
      expect(indicator).not.toBeInTheDocument();
    });
  });

  describe('Edge Cases', () => {
    it('SIDEBAR-P3-ITEM-019: should handle null name gracefully', () => {
      const malformedEntry: DirEntry = {
        name: null as unknown as string,
        isDirectory: false,
        isFile: true,
        isSymlink: false,
      };

      // Should not throw
      expect(() => render(<FileTreeItem entry={malformedEntry} />)).not.toThrow();

      // Should render something (empty or placeholder)
      const item = screen.getByRole('treeitem');
      expect(item).toBeInTheDocument();
    });

    it('SIDEBAR-P3-ITEM-020: should handle long filenames', () => {
      const longName = 'this-is-a-very-long-filename-that-should-be-truncated-with-an-ellipsis-for-better-display.tsx';
      const fileEntry = createFileEntry(longName);
      render(<FileTreeItem entry={fileEntry} />);

      const nameElement = screen.getByText(longName);
      // Should have truncate class
      expect(nameElement).toHaveClass('truncate');
      // Should have title attribute for tooltip
      expect(nameElement).toHaveAttribute('title', longName);
    });
  });
});
