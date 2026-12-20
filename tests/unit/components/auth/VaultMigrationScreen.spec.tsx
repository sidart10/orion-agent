/**
 * Tests for VaultMigrationScreen Component
 * Vault System v1: Phase 12 — Migration
 *
 * Tests the VaultMigrationScreen component for:
 * 1. Auto-starts migration on mount
 * 2. Shows migrating state with spinner
 * 3. Shows done state on success
 * 4. Shows error state on failure with "Continue Anyway" button
 * 5. Calls onComplete after successful migration
 * 6. Calls onError on failure
 * 7. "Continue Anyway" button calls onComplete
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';

// Mock Tauri invoke
const mockInvoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

import { VaultMigrationScreen } from '@/components/auth/VaultMigrationScreen';

/** Flush all pending microtasks and React state updates */
async function flushAsync() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });
}

describe('VaultMigrationScreen', () => {
  const defaultProps = {
    uid: 'test-uid-123',
    onComplete: vi.fn(),
    onError: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  describe('Migrating State', () => {
    it('should show spinner and "Upgrading Your Workspace" text on mount', () => {
      // Never resolve — stay in migrating state
      mockInvoke.mockImplementation(() => new Promise(() => {}));

      render(<VaultMigrationScreen {...defaultProps} />);

      expect(screen.getByText(/upgrading your workspace/i)).toBeInTheDocument();
      expect(screen.getByText(/moving your projects and data/i)).toBeInTheDocument();

      // Check spinner
      const spinner = document.querySelector('.animate-spin');
      expect(spinner).toBeInTheDocument();
    });

    it('should call invoke with run_vault_migration and uid', async () => {
      mockInvoke.mockImplementation(() => new Promise(() => {}));

      render(<VaultMigrationScreen {...defaultProps} />);

      // Wait for the dynamic import to resolve and invoke to be called
      await flushAsync();

      expect(mockInvoke).toHaveBeenCalledWith('run_vault_migration', { uid: 'test-uid-123' });
    });
  });

  describe('Success State', () => {
    it('should show "Migration Complete" after successful migration', async () => {
      mockInvoke.mockResolvedValue({
        migrated: true,
        dirsMoved: ['Projects', 'Areas'],
        dbCopied: true,
      });

      render(<VaultMigrationScreen {...defaultProps} />);

      await flushAsync();

      expect(screen.getByText(/migration complete/i)).toBeInTheDocument();
      expect(screen.getByText(/your vault is ready/i)).toBeInTheDocument();
    });

    it('should call onComplete after a brief delay on success', async () => {
      mockInvoke.mockResolvedValue({
        migrated: true,
        dirsMoved: ['Projects'],
        dbCopied: false,
      });

      render(<VaultMigrationScreen {...defaultProps} />);

      await flushAsync();

      // onComplete is called after a 500ms delay
      expect(defaultProps.onComplete).not.toHaveBeenCalled();

      await act(async () => {
        vi.advanceTimersByTime(600);
      });

      expect(defaultProps.onComplete).toHaveBeenCalledTimes(1);
    });
  });

  describe('Error State', () => {
    it('should show error message on migration failure', async () => {
      mockInvoke.mockRejectedValue(new Error('Move Projects failed: Permission denied'));

      render(<VaultMigrationScreen {...defaultProps} />);

      await flushAsync();

      expect(screen.getByText('Move Projects failed: Permission denied')).toBeInTheDocument();
    });

    it('should show "Continue Anyway" button on error', async () => {
      mockInvoke.mockRejectedValue(new Error('Some error'));

      render(<VaultMigrationScreen {...defaultProps} />);

      await flushAsync();

      expect(screen.getByRole('button', { name: /continue anyway/i })).toBeInTheDocument();
    });

    it('should call onError when migration fails', async () => {
      mockInvoke.mockRejectedValue(new Error('Disk full'));

      render(<VaultMigrationScreen {...defaultProps} />);

      await flushAsync();

      expect(defaultProps.onError).toHaveBeenCalledWith('Disk full');
    });

    it('should call onComplete when "Continue Anyway" is clicked', async () => {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });

      mockInvoke.mockRejectedValue(new Error('Some error'));

      render(<VaultMigrationScreen {...defaultProps} />);

      await flushAsync();

      await act(async () => {
        await user.click(screen.getByRole('button', { name: /continue anyway/i }));
      });

      expect(defaultProps.onComplete).toHaveBeenCalledTimes(1);
    });

    it('should show fallback error text when error has no message', async () => {
      mockInvoke.mockRejectedValue('string error');

      render(<VaultMigrationScreen {...defaultProps} />);

      await flushAsync();

      expect(screen.getByText('string error')).toBeInTheDocument();
    });
  });

  describe('Design tokens', () => {
    it('should use orion-bg background class', () => {
      mockInvoke.mockImplementation(() => new Promise(() => {}));

      const { container } = render(<VaultMigrationScreen {...defaultProps} />);

      const outerDiv = container.firstElementChild as HTMLElement;
      expect(outerDiv.className).toContain('bg-orion-bg');
    });

    it('should not use any rounded-* classes', () => {
      mockInvoke.mockImplementation(() => new Promise(() => {}));

      const { container } = render(<VaultMigrationScreen {...defaultProps} />);

      const html = container.innerHTML;
      expect(html).not.toMatch(/rounded-/);
    });
  });
});
