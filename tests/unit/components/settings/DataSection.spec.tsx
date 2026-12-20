/**
 * Tests for DataSection — Settings → Data v1 (Settings V3 Phase 2).
 *
 * v1 = vault card + composition bar from pure FS reads. Backup / restore /
 * export are Phase 3 and must NOT render (guarded here).
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import type { VaultStats } from '@/lib/ipc/vault';

const mockGetVaultStats = vi.fn();

vi.mock('@/lib/ipc/vault', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ipc/vault')>()),
  getVaultStats: (...args: unknown[]) => mockGetVaultStats(...args),
}));

vi.mock('@/lib/logger', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { DataSection, formatBytes } from '@/components/settings/DataSection';

function makeStats(overrides: Partial<VaultStats> = {}): VaultStats {
  return {
    vaultRoot: '/Users/tester/Orion/vaults/uid-123',
    totalBytes: 52_428_800, // 50 MB
    totalFiles: 1234,
    buckets: [
      { name: 'Projects', bytes: 31_457_280, files: 700 },
      { name: 'Areas', bytes: 10_485_760, files: 300 },
      { name: 'Resources', bytes: 10_485_760, files: 200 },
      { name: 'Archive', bytes: 0, files: 0 },
      { name: 'Inbox', bytes: 0, files: 0 },
      { name: '.orion', bytes: 0, files: 34 },
    ],
    ...overrides,
  };
}

describe('formatBytes', () => {
  it('formats across unit boundaries', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2 KB');
    expect(formatBytes(5_242_880)).toBe('5.0 MB');
    expect(formatBytes(2_147_483_648)).toBe('2.0 GB');
  });
});

describe('DataSection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetVaultStats.mockResolvedValue(makeStats());
  });

  it('renders the vault card with path, size and file count', async () => {
    render(<DataSection />);

    expect(await screen.findByTestId('data-vault-card')).toBeInTheDocument();
    expect(screen.getByTestId('data-vault-path')).toHaveTextContent(
      '/Users/tester/Orion/vaults/uid-123',
    );
    expect(screen.getByTestId('data-vault-size')).toHaveTextContent('50.0 MB');
    expect(screen.getByText('1,234 files')).toBeInTheDocument();
  });

  it('renders composition segments only for non-empty buckets', async () => {
    render(<DataSection />);

    await screen.findByTestId('data-composition-bar');
    expect(screen.getByTestId('data-composition-seg-Projects')).toBeInTheDocument();
    expect(screen.getByTestId('data-composition-seg-Areas')).toBeInTheDocument();
    expect(screen.getByTestId('data-composition-seg-Resources')).toBeInTheDocument();
    // Zero-byte buckets carry no segment.
    expect(screen.queryByTestId('data-composition-seg-Archive')).not.toBeInTheDocument();
    expect(screen.queryByTestId('data-composition-seg-Inbox')).not.toBeInTheDocument();
  });

  it('shows the empty-vault message instead of a bar when the vault is empty', async () => {
    mockGetVaultStats.mockResolvedValue(
      makeStats({
        totalBytes: 0,
        totalFiles: 0,
        buckets: makeStats().buckets.map((b) => ({ ...b, bytes: 0, files: 0 })),
      }),
    );
    render(<DataSection />);

    expect(await screen.findByTestId('data-vault-empty')).toBeInTheDocument();
    expect(screen.queryByTestId('data-composition-bar')).not.toBeInTheDocument();
  });

  it('shows the signed-out message when stats are null', async () => {
    mockGetVaultStats.mockResolvedValue(null);
    render(<DataSection />);

    expect(await screen.findByTestId('data-vault-unavailable')).toBeInTheDocument();
    expect(screen.getByText(/Sign in to see your vault/i)).toBeInTheDocument();
  });

  it('shows the error message when the read fails', async () => {
    mockGetVaultStats.mockRejectedValue(new Error('fs error'));
    render(<DataSection />);

    expect(await screen.findByTestId('data-vault-unavailable')).toBeInTheDocument();
    expect(screen.getByText(/Could not read the vault/i)).toBeInTheDocument();
  });

  it('does NOT render any backup / restore / export controls (Phase 3 guard)', async () => {
    render(<DataSection />);
    await screen.findByTestId('data-vault-card');

    // Guard the Phase-3 surface specifically — by name, not a blanket
    // no-buttons assertion (an unrelated future button shouldn't trip this).
    expect(screen.queryByRole('button', { name: /backup/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /restore/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /export/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/backup/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/restore/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/export/i)).not.toBeInTheDocument();
  });
});
