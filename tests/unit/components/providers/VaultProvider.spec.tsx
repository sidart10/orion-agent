/**
 * Tests for VaultProvider Component
 * Vault System v1: Phase 3 — Provider Restructure
 *
 * Tests the VaultProvider component for:
 * 1. Loading state on initial render (Tauri environment)
 * 2. Ready state after successful vault init
 * 3. Error state on vault init failure
 * 4. Retry functionality on error
 * 5. useVault hook context enforcement
 * 6. SSG/non-Tauri bypass (immediate ready)
 * 7. Exports
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import React from 'react';

// Mock vault IPC wrappers
const mockEnsureVaultDirs = vi.fn();
const mockSetActiveVault = vi.fn();

vi.mock('@/lib/ipc/vault', () => ({
  ensureVaultDirs: (...args: unknown[]) => mockEnsureVaultDirs(...args),
  setActiveVault: (...args: unknown[]) => mockSetActiveVault(...args),
}));

// Mock Tauri invoke — VaultProvider dynamically imports this to check migration
const mockInvoke = vi.fn().mockResolvedValue(false);
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

// Mock path-service — VaultProvider calls setVaultRoot/clearVaultRoot
vi.mock('@/lib/path-service', () => ({
  isPathServiceReady: vi.fn(() => true),
  setVaultRoot: vi.fn(),
  clearVaultRoot: vi.fn(),
}));

// Use real vaultStore (pure Zustand, no IPC deps)
import { useVaultStore } from '@/stores/vaultStore';

// Import component under test
import { VaultProvider, useVault } from '@/components/providers/VaultProvider';

const mockPaths = {
  vaultRoot: '/Users/test/Orion/vaults/uid123',
  profileRoot: '/Users/test/Library/Application Support/com.orion.butler/profiles/uid123',
  dbPath: '/Users/test/Library/Application Support/com.orion.butler/profiles/uid123/orion.db',
  sdkSessionsDir: '/Users/test/Library/Application Support/com.orion.butler/profiles/uid123/sdk-sessions',
  contextDir: '/Users/test/Library/Application Support/com.orion.butler/profiles/uid123/context',
};

/** Flush all pending microtasks and React state updates */
async function flushAsync() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });
}

describe('VaultProvider', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Reset zustand store to initial state
    useVaultStore.getState().reset();
    // Simulate Tauri environment by adding __TAURI__ to existing window
    // (vi.stubGlobal('window', {...}) would replace the entire window, breaking
    // MutationObserver and other DOM APIs that RTL's waitFor/findBy rely on)
    Object.defineProperty(window, '__TAURI__', { value: {}, writable: true, configurable: true });
    // Default: no migration needed
    mockInvoke.mockResolvedValue(false);
  });

  afterEach(() => {
    cleanup();
    // Clean up __TAURI__ property (set via Object.defineProperty in beforeEach)
    delete (window as unknown as Record<string, unknown>).__TAURI__;
    vi.unstubAllGlobals();
  });

  describe('Loading State', () => {
    it('should show loading state initially in Tauri environment', () => {
      // Never resolve - stay in loading state
      mockEnsureVaultDirs.mockImplementation(() => new Promise(() => {}));

      render(
        <VaultProvider uid="uid123">
          <div data-testid="content">Content</div>
        </VaultProvider>
      );

      expect(screen.getByText(/loading your vault/i)).toBeInTheDocument();
      expect(screen.queryByTestId('content')).not.toBeInTheDocument();
    });

    it('should have a spinner with animate-spin class', () => {
      mockEnsureVaultDirs.mockImplementation(() => new Promise(() => {}));

      render(
        <VaultProvider uid="uid123">
          <div>Content</div>
        </VaultProvider>
      );

      const spinner = document.querySelector('.animate-spin');
      expect(spinner).toBeInTheDocument();
    });
  });

  describe('Ready State', () => {
    // retry: VaultProvider init has 3 async steps (2 dynamic imports + migration check).
    // Under full parallel suite load (~2286 files), event loop congestion can prevent
    // React state updates from flushing within findByTestId's polling window.
    it('should render children after successful vault init', { retry: 2 }, async () => {
      mockEnsureVaultDirs.mockResolvedValue(mockPaths);
      mockSetActiveVault.mockResolvedValue(mockPaths);

      render(
        <VaultProvider uid="uid123">
          <div data-testid="content">Content</div>
        </VaultProvider>
      );

      const content = await screen.findByTestId('content', {}, { timeout: 5000 });
      expect(content).toBeInTheDocument();
    });

    it('should call ensureVaultDirs with the uid', async () => {
      mockEnsureVaultDirs.mockResolvedValue(mockPaths);
      mockSetActiveVault.mockResolvedValue(mockPaths);

      render(
        <VaultProvider uid="uid123">
          <div>Content</div>
        </VaultProvider>
      );

      await flushAsync();

      expect(mockEnsureVaultDirs).toHaveBeenCalledWith('uid123');
    });

    it('should call setActiveVault with the uid', async () => {
      mockEnsureVaultDirs.mockResolvedValue(mockPaths);
      mockSetActiveVault.mockResolvedValue(mockPaths);

      render(
        <VaultProvider uid="uid123">
          <div>Content</div>
        </VaultProvider>
      );

      await flushAsync();

      expect(mockSetActiveVault).toHaveBeenCalledWith('uid123');
    });

    it('should update the vault store with uid and paths', async () => {
      mockEnsureVaultDirs.mockResolvedValue(mockPaths);
      mockSetActiveVault.mockResolvedValue(mockPaths);

      render(
        <VaultProvider uid="uid123">
          <div data-testid="content">Content</div>
        </VaultProvider>
      );

      await flushAsync();

      const state = useVaultStore.getState();
      expect(state.activeUid).toBe('uid123');
      expect(state.paths).toEqual(mockPaths);
    });
  });

  describe('Error State', () => {
    it('should show error message on vault init failure', async () => {
      mockEnsureVaultDirs.mockRejectedValue(new Error('Disk full'));

      render(
        <VaultProvider uid="uid123">
          <div data-testid="content">Content</div>
        </VaultProvider>
      );

      await flushAsync();

      expect(screen.getByText('Disk full')).toBeInTheDocument();
      expect(screen.queryByTestId('content')).not.toBeInTheDocument();
    });

    it('should show a Retry button on error', async () => {
      mockEnsureVaultDirs.mockRejectedValue(new Error('Disk full'));

      render(
        <VaultProvider uid="uid123">
          <div>Content</div>
        </VaultProvider>
      );

      await flushAsync();

      expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument();
    });

    it('should retry vault init when Retry is clicked', async () => {
      const user = userEvent.setup();

      // First call fails, second succeeds
      mockEnsureVaultDirs
        .mockRejectedValueOnce(new Error('Transient error'))
        .mockResolvedValueOnce(mockPaths);
      mockSetActiveVault.mockResolvedValue(mockPaths);

      render(
        <VaultProvider uid="uid123">
          <div data-testid="content">Content</div>
        </VaultProvider>
      );

      await flushAsync();

      // Should be in error state
      expect(screen.getByText('Transient error')).toBeInTheDocument();

      // Click retry
      await act(async () => {
        await user.click(screen.getByRole('button', { name: /retry/i }));
      });

      await flushAsync();

      // Should transition to ready
      expect(screen.getByTestId('content')).toBeInTheDocument();
      expect(mockEnsureVaultDirs).toHaveBeenCalledTimes(2);
    });
  });

  describe('SSG / Non-Tauri Environment', () => {
    it('should render children immediately when not in Tauri', async () => {
      // Simulate non-Tauri window (remove __TAURI__ added in beforeEach)
      delete (window as unknown as Record<string, unknown>).__TAURI__;

      render(
        <VaultProvider uid="uid123">
          <div data-testid="content">Content</div>
        </VaultProvider>
      );

      await flushAsync();

      expect(screen.getByTestId('content')).toBeInTheDocument();

      // IPC should not have been called
      expect(mockEnsureVaultDirs).not.toHaveBeenCalled();
      expect(mockSetActiveVault).not.toHaveBeenCalled();
    });
  });

  describe('useVault Hook', () => {
    it('should throw error when used outside VaultProvider', () => {
      const TestComponent = () => {
        useVault();
        return <div>Test</div>;
      };

      // Suppress console.error for expected error
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});

      expect(() => render(<TestComponent />)).toThrow(
        'useVault must be used within VaultProvider'
      );

      spy.mockRestore();
    });

    it('should provide paths and uid when inside VaultProvider', async () => {
      mockEnsureVaultDirs.mockResolvedValue(mockPaths);
      mockSetActiveVault.mockResolvedValue(mockPaths);

      let capturedContext: { paths: typeof mockPaths; uid: string } | null = null;

      const Consumer = () => {
        const ctx = useVault();
        capturedContext = ctx;
        return <div data-testid="consumer">Got context</div>;
      };

      render(
        <VaultProvider uid="uid123">
          <Consumer />
        </VaultProvider>
      );

      await flushAsync();

      expect(screen.getByTestId('consumer')).toBeInTheDocument();
      expect(capturedContext).not.toBeNull();
      expect(capturedContext!.uid).toBe('uid123');
      expect(capturedContext!.paths).toEqual(mockPaths);
    });
  });

  describe('Exports', () => {
    it('should export VaultProvider component', () => {
      expect(VaultProvider).toBeDefined();
      expect(typeof VaultProvider).toBe('function');
    });

    it('should export useVault hook', () => {
      expect(useVault).toBeDefined();
      expect(typeof useVault).toBe('function');
    });
  });
});
