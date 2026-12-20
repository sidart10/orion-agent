/**
 * Phase 5: Path Service Dev Warning Tests
 *
 * Tests that getOrionRoot() emits a console.warn in development mode
 * when the vault root is not set.
 *
 * Since the global test setup mocks @/lib/path-service entirely,
 * we use vi.importActual to test the real implementation.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Override the global mock to use the actual module
vi.mock('@tauri-apps/api/path', () => ({
  homeDir: vi.fn().mockResolvedValue('/Users/test'),
}));

vi.mock('@/lib/para/paths', () => ({
  ORION_ROOT: 'Orion',
  PROJECTS_DIR: 'Projects',
  AREAS_DIR: 'Areas',
  RESOURCES_DIR: 'Resources',
  ARCHIVE_DIR: 'Archive',
  INBOX_DIR: 'Inbox',
  ORION_SYSTEM_DIR: '.orion',
  buildOrionPath: vi.fn((...segs: string[]) => `Orion/${segs.join('/')}`),
}));

// Import the actual (non-mocked) path-service module
vi.mock('@/lib/path-service', async () => {
  const actual = await vi.importActual<typeof import('@/lib/path-service')>('@/lib/path-service');
  return actual;
});

import {
  getOrionRoot,
  _resetPathService,
  _setHomeDir,
  setVaultRoot,
  clearVaultRoot,
} from '@/lib/path-service';

describe('getOrionRoot() dev warning (Phase 5)', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  const originalNodeEnv = process.env.NODE_ENV;

  beforeEach(() => {
    _resetPathService();
    _setHomeDir('/Users/test');
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    _resetPathService();
    vi.stubEnv('NODE_ENV', originalNodeEnv ?? 'test');
    vi.unstubAllEnvs();
  });

  it('warns in development when vault root is not set', () => {
    vi.stubEnv('NODE_ENV', 'development');

    const result = getOrionRoot();

    // Should still return a valid path (legacy fallback)
    expect(result).toBe('/Users/test/Orion');

    // Should have emitted a warning
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('[PathService]')
    );
  });

  it('does NOT warn when vault root IS set', () => {
    vi.stubEnv('NODE_ENV', 'development');

    setVaultRoot('/Users/test/Orion/vaults/uid123');
    const result = getOrionRoot();

    expect(result).toBe('/Users/test/Orion/vaults/uid123');
    expect(warnSpy).not.toHaveBeenCalled();

    clearVaultRoot();
  });

  it('does NOT warn in production even without vault root', () => {
    vi.stubEnv('NODE_ENV', 'production');

    const result = getOrionRoot();

    expect(result).toBe('/Users/test/Orion');
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('does NOT warn in test environment', () => {
    vi.stubEnv('NODE_ENV', 'test');

    const result = getOrionRoot();

    expect(result).toBe('/Users/test/Orion');
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
