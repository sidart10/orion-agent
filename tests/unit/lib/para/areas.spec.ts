/**
 * Tests for Areas Directory Initialization
 * Story 4.3: Create Areas Directory
 *
 * TDD Phase: RED - Write failing tests first
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock the Tauri FS plugin before importing the module under test
vi.mock('@tauri-apps/plugin-fs', () => ({
  mkdir: vi.fn(),
  exists: vi.fn(),
  writeTextFile: vi.fn(),
  readTextFile: vi.fn(),
}));

// Import after mocking
import { mkdir, exists } from '@tauri-apps/plugin-fs';

const MOCK_ROOT = '/mock/home/Orion';

describe('Areas Directory Initialization (Story 4.3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default: directories don't exist yet
    vi.mocked(exists).mockResolvedValue(false);
    vi.mocked(mkdir).mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  describe('initAreasDirectory', () => {
    it('should return a Result type', async () => {
      const { initAreasDirectory } = await import('@/lib/para/areas');
      const result = await initAreasDirectory();

      expect(typeof result.isOk).toBe('function');
      expect(typeof result.isErr).toBe('function');
    });

    it('should create Areas directory when it does not exist', async () => {
      vi.mocked(exists).mockResolvedValue(false);

      const { initAreasDirectory } = await import('@/lib/para/areas');
      const result = await initAreasDirectory();

      expect(result.isOk()).toBe(true);
      expect(mkdir).toHaveBeenCalledWith(
        `${MOCK_ROOT}/Areas`,
        expect.objectContaining({
          recursive: true,
        })
      );
    });

    it('should be idempotent - not error when directory already exists', async () => {
      vi.mocked(exists).mockResolvedValue(true);

      const { initAreasDirectory } = await import('@/lib/para/areas');

      const result1 = await initAreasDirectory();
      const result2 = await initAreasDirectory();

      expect(result1.isOk()).toBe(true);
      expect(result2.isOk()).toBe(true);
    });

    it('should skip directory creation if it already exists', async () => {
      vi.mocked(exists).mockResolvedValue(true);

      const { initAreasDirectory } = await import('@/lib/para/areas');
      await initAreasDirectory();

      expect(mkdir).not.toHaveBeenCalled();
    });

    it('should return success result with created items info', async () => {
      vi.mocked(exists).mockResolvedValue(false);

      const { initAreasDirectory } = await import('@/lib/para/areas');
      const result = await initAreasDirectory();

      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value.created).toBeDefined();
        expect(Array.isArray(result.value.created)).toBe(true);
      }
    });

    it('should return error Result when mkdir fails', async () => {
      vi.mocked(exists).mockResolvedValue(false);
      vi.mocked(mkdir).mockRejectedValue(new Error('Permission denied'));

      const { initAreasDirectory } = await import('@/lib/para/areas');
      const result = await initAreasDirectory();

      expect(result.isErr()).toBe(true);
      if (result.isErr()) {
        expect(result.error.code).toBe('FS_ERROR');
        expect(result.error.message).toContain('Permission denied');
      }
    });

    it('should return error Result when exists check fails', async () => {
      vi.mocked(exists).mockRejectedValue(new Error('Network error'));

      const { initAreasDirectory } = await import('@/lib/para/areas');
      const result = await initAreasDirectory();

      expect(result.isErr()).toBe(true);
      if (result.isErr()) {
        expect(result.error.code).toBe('FS_ERROR');
      }
    });

    it('should log creation events', async () => {
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.mocked(exists).mockResolvedValue(false);

      const { initAreasDirectory } = await import('@/lib/para/areas');
      await initAreasDirectory();

      expect(consoleSpy).toHaveBeenCalled();
      const logCalls = consoleSpy.mock.calls.flat().join(' ');
      expect(logCalls).toMatch(/areas|creat/i);

      consoleSpy.mockRestore();
    });

    it('should use absolute paths (no BaseDirectory)', async () => {
      vi.mocked(exists).mockResolvedValue(false);

      const { initAreasDirectory } = await import('@/lib/para/areas');
      await initAreasDirectory();

      for (const call of vi.mocked(mkdir).mock.calls) {
        expect(String(call[0])).toMatch(/^\//);
        expect(call[1]).not.toHaveProperty('baseDir');
      }
    });
  });

  describe('Error handling', () => {
    it('should wrap unknown errors in AreasInitError', async () => {
      vi.mocked(exists).mockRejectedValue('unknown string error');

      const { initAreasDirectory } = await import('@/lib/para/areas');
      const result = await initAreasDirectory();

      expect(result.isErr()).toBe(true);
      if (result.isErr()) {
        expect(result.error.code).toBe('FS_ERROR');
        expect(result.error.message).toBeDefined();
      }
    });

    it('should preserve original error in AreasInitError', async () => {
      const originalError = new Error('Original error message');
      vi.mocked(exists).mockRejectedValue(originalError);

      const { initAreasDirectory } = await import('@/lib/para/areas');
      const result = await initAreasDirectory();

      expect(result.isErr()).toBe(true);
      if (result.isErr()) {
        expect(result.error.cause).toBe(originalError);
      }
    });
  });
});
