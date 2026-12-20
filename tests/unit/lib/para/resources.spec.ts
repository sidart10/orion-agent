/**
 * Tests for Resources Directory Initialization
 * Story 4.4: Create Resources Directory
 *
 * TDD Phase: RED - Write failing tests first
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Mock the Tauri FS plugin before importing the module under test
vi.mock('@tauri-apps/plugin-fs', () => ({
  mkdir: vi.fn(),
  writeTextFile: vi.fn(),
  readTextFile: vi.fn(),
  exists: vi.fn(),
}));

// Import after mocking
import { mkdir, exists } from '@tauri-apps/plugin-fs';
import {
  initResourcesDirectory,
  RESOURCES_CONTACTS_DIR,
  type ResourcesInitResult,
  type ResourcesInitError,
} from '@/lib/para/resources';

const MOCK_ROOT = '/mock/home/Orion';

describe('Resources Directory Initialization (Story 4.4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default: directories/files don't exist yet
    vi.mocked(exists).mockResolvedValue(false);
    vi.mocked(mkdir).mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  describe('Constants', () => {
    it('should export RESOURCES_CONTACTS_DIR as "contacts"', () => {
      expect(RESOURCES_CONTACTS_DIR).toBe('contacts');
    });
  });

  describe('initResourcesDirectory', () => {
    it('should return a Result type', async () => {
      const result = await initResourcesDirectory();

      expect(typeof result.isOk).toBe('function');
      expect(typeof result.isErr).toBe('function');
    });

    it('should create Resources directory when it does not exist', async () => {
      vi.mocked(exists).mockResolvedValue(false);

      const result = await initResourcesDirectory();

      expect(result.isOk()).toBe(true);
      expect(mkdir).toHaveBeenCalledWith(
        `${MOCK_ROOT}/Resources`,
        expect.objectContaining({ recursive: true })
      );
    });

    it('should create contacts subdirectory', async () => {
      vi.mocked(exists).mockResolvedValue(false);

      const result = await initResourcesDirectory();

      expect(result.isOk()).toBe(true);
      expect(mkdir).toHaveBeenCalledWith(
        `${MOCK_ROOT}/Resources/contacts`,
        expect.objectContaining({ recursive: true })
      );
    });

    it('should be idempotent - not error when directories already exist', async () => {
      vi.mocked(exists).mockResolvedValue(true);

      const result1 = await initResourcesDirectory();
      const result2 = await initResourcesDirectory();

      expect(result1.isOk()).toBe(true);
      expect(result2.isOk()).toBe(true);
    });

    it('should skip directory creation if directories already exist', async () => {
      vi.mocked(exists).mockResolvedValue(true);

      await initResourcesDirectory();

      expect(mkdir).not.toHaveBeenCalled();
    });

    it('should return ResourcesInitResult with created directories info', async () => {
      vi.mocked(exists).mockResolvedValue(false);

      const result = await initResourcesDirectory();

      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        const value: ResourcesInitResult = result.value;
        expect(value.created).toBeDefined();
        expect(Array.isArray(value.created)).toBe(true);
        expect(value.skipped).toBeDefined();
        expect(Array.isArray(value.skipped)).toBe(true);
      }
    });

    it('should return created list with Resources directory and all subdirectories', async () => {
      vi.mocked(exists).mockResolvedValue(false);

      const result = await initResourcesDirectory();

      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value.created).toContain(`${MOCK_ROOT}/Resources`);
        expect(result.value.created).toContain(`${MOCK_ROOT}/Resources/contacts`);
      }
    });

    it('should return index file path in result', async () => {
      vi.mocked(exists).mockResolvedValue(false);

      const result = await initResourcesDirectory();

      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        expect(result.value.indexPath).toBe(`${MOCK_ROOT}/Resources/_index.yaml`);
      }
    });

    it('should return error Result when mkdir fails', async () => {
      vi.mocked(exists).mockResolvedValue(false);
      vi.mocked(mkdir).mockRejectedValue(new Error('Permission denied'));

      const result = await initResourcesDirectory();

      expect(result.isErr()).toBe(true);
      if (result.isErr()) {
        const error: ResourcesInitError = result.error;
        expect(error.code).toBe('FS_ERROR');
        expect(error.message).toContain('Permission denied');
      }
    });

    it('should return error Result when exists check fails', async () => {
      vi.mocked(exists).mockRejectedValue(new Error('Network error'));

      const result = await initResourcesDirectory();

      expect(result.isErr()).toBe(true);
      if (result.isErr()) {
        expect(result.error.code).toBe('FS_ERROR');
      }
    });

    it('should log creation events', async () => {
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.mocked(exists).mockResolvedValue(false);

      await initResourcesDirectory();

      expect(consoleSpy).toHaveBeenCalled();
      const logCalls = consoleSpy.mock.calls.flat().join(' ');
      expect(logCalls).toMatch(/resource|orion|creat/i);

      consoleSpy.mockRestore();
    });

    it('should handle partial existence (Resources exists, subdirs do not)', async () => {
      vi.mocked(exists)
        .mockResolvedValueOnce(true)   // Resources exists
        .mockResolvedValueOnce(false); // contacts doesn't exist

      const result = await initResourcesDirectory();

      expect(result.isOk()).toBe(true);
      // Should create 1 subdir (contacts), but not main dir
      expect(mkdir).toHaveBeenCalledTimes(1);
    });

    it('should use absolute paths (no BaseDirectory)', async () => {
      vi.mocked(exists).mockResolvedValue(false);

      await initResourcesDirectory();

      for (const call of vi.mocked(mkdir).mock.calls) {
        expect(String(call[0])).toMatch(/^\//);
        expect(call[1]).not.toHaveProperty('baseDir');
      }
    });
  });

  describe('Error handling', () => {
    it('should wrap unknown errors in ResourcesInitError', async () => {
      vi.mocked(exists).mockRejectedValue('unknown string error');

      const result = await initResourcesDirectory();

      expect(result.isErr()).toBe(true);
      if (result.isErr()) {
        expect(result.error.code).toBe('FS_ERROR');
        expect(result.error.message).toBeDefined();
      }
    });

    it('should preserve original error in ResourcesInitError', async () => {
      const originalError = new Error('Original error message');
      vi.mocked(exists).mockRejectedValue(originalError);

      const result = await initResourcesDirectory();

      expect(result.isErr()).toBe(true);
      if (result.isErr()) {
        expect(result.error.cause).toBe(originalError);
      }
    });
  });
});
