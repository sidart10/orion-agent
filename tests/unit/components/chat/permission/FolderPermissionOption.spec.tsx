/**
 * FolderPermissionOption Tests
 *
 * Smart Permission System - Phase 2
 * Tests for the folder permission checkbox option.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { FolderPermissionOption } from '@/components/chat/permission/FolderPermissionOption';

// Mock the folder permission IPC
vi.mock('@/lib/ipc/folderPermission', () => ({
  isBroadFolderPath: vi.fn().mockResolvedValue(false),
  getParentFolder: vi.fn((path: string) => {
    const lastSlash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
    if (lastSlash <= 0) return '/';
    return path.substring(0, lastSlash);
  }),
  isFileTool: vi.fn((toolName: string) =>
    ['Read', 'Write', 'Edit', 'Grep', 'Glob'].includes(toolName)
  ),
}));

import { isBroadFolderPath } from '@/lib/ipc/folderPermission';

describe('FolderPermissionOption', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(isBroadFolderPath).mockResolvedValue(false);
  });

  describe('visibility', () => {
    it('renders for Read tool with file_path input', () => {
      render(
        <FolderPermissionOption
          toolName="Read"
          input={{ file_path: '/Users/test/project/src/file.ts' }}
        />
      );

      expect(screen.getByRole('checkbox')).toBeInTheDocument();
      expect(screen.getByText(/Allow all access to/)).toBeInTheDocument();
      expect(screen.getByText('/Users/test/project/src')).toBeInTheDocument();
    });

    it('renders for Write tool with file_path input', () => {
      render(
        <FolderPermissionOption
          toolName="Write"
          input={{ file_path: '/home/user/docs/readme.md' }}
        />
      );

      expect(screen.getByRole('checkbox')).toBeInTheDocument();
      expect(screen.getByText('/home/user/docs')).toBeInTheDocument();
    });

    it('renders for Edit tool with file_path input', () => {
      render(
        <FolderPermissionOption
          toolName="Edit"
          input={{ file_path: '/var/log/app.log', old_string: 'foo', new_string: 'bar' }}
        />
      );

      expect(screen.getByRole('checkbox')).toBeInTheDocument();
      expect(screen.getByText('/var/log')).toBeInTheDocument();
    });

    it('renders for Grep tool with path input', () => {
      render(
        <FolderPermissionOption
          toolName="Grep"
          input={{ pattern: 'test', path: '/Users/test/project/src' }}
        />
      );

      expect(screen.getByRole('checkbox')).toBeInTheDocument();
      expect(screen.getByText('/Users/test/project')).toBeInTheDocument();
    });

    it('renders for Glob tool with pattern containing wildcard', () => {
      render(
        <FolderPermissionOption
          toolName="Glob"
          input={{ pattern: '/Users/test/project/**/*.ts' }}
        />
      );

      expect(screen.getByRole('checkbox')).toBeInTheDocument();
      expect(screen.getByText('/Users/test/project')).toBeInTheDocument();
    });

    it('does not render for non-file tools', () => {
      const { container } = render(
        <FolderPermissionOption
          toolName="Bash"
          input={{ command: 'ls -la' }}
        />
      );

      expect(container).toBeEmptyDOMElement();
    });

    it('does not render for WebSearch tool', () => {
      const { container } = render(
        <FolderPermissionOption
          toolName="WebSearch"
          input={{ query: 'test search' }}
        />
      );

      expect(container).toBeEmptyDOMElement();
    });

    it('does not render when input has no file path', () => {
      const { container } = render(
        <FolderPermissionOption
          toolName="Read"
          input={{}}
        />
      );

      expect(container).toBeEmptyDOMElement();
    });

    it('does not render for null input', () => {
      const { container } = render(
        <FolderPermissionOption
          toolName="Read"
          input={null as unknown as Record<string, unknown>}
        />
      );

      expect(container).toBeEmptyDOMElement();
    });
  });

  describe('checkbox interaction', () => {
    it('starts unchecked by default', () => {
      render(
        <FolderPermissionOption
          toolName="Read"
          input={{ file_path: '/Users/test/file.ts' }}
        />
      );

      expect(screen.getByRole('checkbox')).not.toBeChecked();
    });

    it('calls onFolderPermissionChange when checked', () => {
      const onChange = vi.fn();
      render(
        <FolderPermissionOption
          toolName="Read"
          input={{ file_path: '/Users/test/project/file.ts' }}
          onFolderPermissionChange={onChange}
        />
      );

      fireEvent.click(screen.getByRole('checkbox'));

      expect(onChange).toHaveBeenCalledWith(true, '/Users/test/project');
    });

    it('calls onFolderPermissionChange with false when unchecked', () => {
      const onChange = vi.fn();
      render(
        <FolderPermissionOption
          toolName="Read"
          input={{ file_path: '/Users/test/project/file.ts' }}
          onFolderPermissionChange={onChange}
        />
      );

      const checkbox = screen.getByRole('checkbox');
      fireEvent.click(checkbox); // Check
      fireEvent.click(checkbox); // Uncheck

      expect(onChange).toHaveBeenLastCalledWith(false, '/Users/test/project');
    });
  });

  describe('broad path warning', () => {
    it('shows warning when path is broad and checkbox is checked', async () => {
      vi.mocked(isBroadFolderPath).mockResolvedValue(true);

      render(
        <FolderPermissionOption
          toolName="Read"
          input={{ file_path: '/Users/test/file.ts' }}
        />
      );

      // Check the checkbox
      fireEvent.click(screen.getByRole('checkbox'));

      await waitFor(() => {
        expect(screen.getByText(/grants access to a broad folder/)).toBeInTheDocument();
      });
    });

    it('does not show warning when path is broad but checkbox is unchecked', async () => {
      vi.mocked(isBroadFolderPath).mockResolvedValue(true);

      render(
        <FolderPermissionOption
          toolName="Read"
          input={{ file_path: '/Users/test/file.ts' }}
        />
      );

      // Wait for async check to complete
      await waitFor(() => {
        expect(isBroadFolderPath).toHaveBeenCalled();
      });

      // Warning should not be visible when unchecked
      expect(screen.queryByText(/grants access to a broad folder/)).not.toBeInTheDocument();
    });

    it('does not show warning when path is not broad', async () => {
      vi.mocked(isBroadFolderPath).mockResolvedValue(false);

      render(
        <FolderPermissionOption
          toolName="Read"
          input={{ file_path: '/Users/test/deep/nested/project/src/file.ts' }}
        />
      );

      fireEvent.click(screen.getByRole('checkbox'));

      await waitFor(() => {
        expect(isBroadFolderPath).toHaveBeenCalled();
      });

      expect(screen.queryByText(/grants access to a broad folder/)).not.toBeInTheDocument();
    });
  });

  describe('file path extraction', () => {
    it('extracts folder from file_path property', () => {
      render(
        <FolderPermissionOption
          toolName="Write"
          input={{ file_path: '/a/b/c/d/file.ts' }}
        />
      );

      expect(screen.getByText('/a/b/c/d')).toBeInTheDocument();
    });

    it('extracts folder from path property', () => {
      render(
        <FolderPermissionOption
          toolName="Grep"
          input={{ pattern: 'search', path: '/a/b/c/d' }}
        />
      );

      // Parent of /a/b/c/d is /a/b/c
      expect(screen.getByText('/a/b/c')).toBeInTheDocument();
    });

    it('extracts base path from Glob pattern with wildcard', () => {
      render(
        <FolderPermissionOption
          toolName="Glob"
          input={{ pattern: '/project/src/**/*.ts' }}
        />
      );

      expect(screen.getByText('/project/src')).toBeInTheDocument();
    });

    it('handles root path gracefully', () => {
      render(
        <FolderPermissionOption
          toolName="Read"
          input={{ file_path: '/file.ts' }}
        />
      );

      expect(screen.getByText('/')).toBeInTheDocument();
    });
  });

  describe('accessibility', () => {
    it('has accessible checkbox label', () => {
      render(
        <FolderPermissionOption
          toolName="Read"
          input={{ file_path: '/Users/test/project/file.ts' }}
        />
      );

      const checkbox = screen.getByRole('checkbox');
      expect(checkbox).toBeInTheDocument();
      // The label wraps the checkbox, making it accessible
      const label = checkbox.closest('label');
      expect(label).toBeInTheDocument();
    });

    it('displays folder path in code element', () => {
      render(
        <FolderPermissionOption
          toolName="Read"
          input={{ file_path: '/Users/test/project/file.ts' }}
        />
      );

      const code = screen.getByText('/Users/test/project');
      expect(code.tagName).toBe('CODE');
    });
  });
});
