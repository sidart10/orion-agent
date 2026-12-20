/**
 * Tests for VaultProvider Migration Detection
 * Vault System v1: Phase 12 — Migration integration in VaultProvider
 *
 * Tests that VaultProvider:
 * 1. Checks if migration is needed after vault init
 * 2. Renders VaultMigrationScreen when migration is needed
 * 3. Re-initializes vault after migration completes
 * 4. Proceeds normally when no migration is needed
 * 5. Handles migration check failure gracefully (continues normally)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, act } from '@testing-library/react';
import React from 'react';

// Mock vault IPC wrappers
const mockEnsureVaultDirs = vi.fn();
const mockSetActiveVault = vi.fn();

vi.mock('@/lib/ipc/vault', () => ({
  ensureVaultDirs: (...args: unknown[]) => mockEnsureVaultDirs(...args),
  setActiveVault: (...args: unknown[]) => mockSetActiveVault(...args),
}));

// Mock Tauri invoke for migration check
const mockInvoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

// Mock path-service
vi.mock('@/lib/path-service', () => ({
  isPathServiceReady: vi.fn(() => true),
  setVaultRoot: vi.fn(),
  clearVaultRoot: vi.fn(),
}));

// Use real vaultStore (pure Zustand, no IPC deps)
import { useVaultStore } from '@/stores/vaultStore';
import { VaultProvider } from '@/components/providers/VaultProvider';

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

describe('VaultProvider — Migration Detection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useVaultStore.getState().reset();
    // Default: simulate Tauri environment
    vi.stubGlobal('window', { __TAURI__: {} });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('should check for migration after vault init succeeds', async () => {
    mockEnsureVaultDirs.mockResolvedValue(mockPaths);
    mockSetActiveVault.mockResolvedValue(mockPaths);
    // Migration check returns false (no migration needed)
    mockInvoke.mockResolvedValue(false);

    render(
      <VaultProvider uid="uid123">
        <div data-testid="content">Content</div>
      </VaultProvider>
    );

    await flushAsync();

    // Should have called check_vault_migration_needed
    expect(mockInvoke).toHaveBeenCalledWith('check_vault_migration_needed', { uid: 'uid123' });
    // Content should be rendered (no migration needed)
    expect(screen.getByTestId('content')).toBeInTheDocument();
  });

  it('should render migration screen when migration is needed', async () => {
    mockEnsureVaultDirs.mockResolvedValue(mockPaths);
    mockSetActiveVault.mockResolvedValue(mockPaths);
    // Migration check returns true
    mockInvoke.mockImplementation((cmd: string) => {
      if (cmd === 'check_vault_migration_needed') return Promise.resolve(true);
      // run_vault_migration — never resolve to keep in migrating state
      if (cmd === 'run_vault_migration') return new Promise(() => {});
      return Promise.resolve();
    });

    render(
      <VaultProvider uid="uid123">
        <div data-testid="content">Content</div>
      </VaultProvider>
    );

    await flushAsync();

    // Should show migration screen, not content
    expect(screen.getByText(/upgrading your workspace/i)).toBeInTheDocument();
    expect(screen.queryByTestId('content')).not.toBeInTheDocument();
  });

  it('should proceed normally when migration check fails', async () => {
    mockEnsureVaultDirs.mockResolvedValue(mockPaths);
    mockSetActiveVault.mockResolvedValue(mockPaths);
    // Migration check throws
    mockInvoke.mockRejectedValue(new Error('Command not found'));

    render(
      <VaultProvider uid="uid123">
        <div data-testid="content">Content</div>
      </VaultProvider>
    );

    await flushAsync();

    // Should still render content (migration check failure is non-fatal)
    expect(screen.getByTestId('content')).toBeInTheDocument();
  });

  it('should proceed normally when migration is not needed', async () => {
    mockEnsureVaultDirs.mockResolvedValue(mockPaths);
    mockSetActiveVault.mockResolvedValue(mockPaths);
    mockInvoke.mockResolvedValue(false);

    render(
      <VaultProvider uid="uid123">
        <div data-testid="content">Content</div>
      </VaultProvider>
    );

    await flushAsync();

    expect(screen.getByTestId('content')).toBeInTheDocument();
    // Should NOT show migration screen
    expect(screen.queryByText(/upgrading your workspace/i)).not.toBeInTheDocument();
  });
});
