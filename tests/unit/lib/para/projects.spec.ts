/**
 * Tests for PARA Projects Directory Initialization
 * Story 4.2: Create Projects Directory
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
import { initProjectsDirectory, type ProjectsInitResult, type ProjectsInitError } from '@/lib/para/projects';

const MOCK_ROOT = '/mock/home/Orion';

describe('PARA Projects Directory Initialization (Story 4.2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default: directories/files don't exist yet
    vi.mocked(exists).mockResolvedValue(false);
    vi.mocked(mkdir).mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.resetAllMocks();
  });

  describe('initProjectsDirectory', () => {
    it('should return a Result type', async () => {
      const result = await initProjectsDirectory();

      // Result should have isOk/isErr methods (neverthrow pattern)
      expect(typeof result.isOk).toBe('function');
      expect(typeof result.isErr).toBe('function');
    });

    it('should create Projects directory when it does not exist', async () => {
      vi.mocked(exists).mockResolvedValue(false);

      const result = await initProjectsDirectory();

      expect(result.isOk()).toBe(true);
      expect(mkdir).toHaveBeenCalledWith(
        `${MOCK_ROOT}/Projects`,
        expect.objectContaining({
          recursive: true,
        })
      );
    });

    it('should be idempotent - not error when directory already exists', async () => {
      // Directory and index already exist
      vi.mocked(exists).mockResolvedValue(true);

      const result1 = await initProjectsDirectory();
      const result2 = await initProjectsDirectory();

      expect(result1.isOk()).toBe(true);
      expect(result2.isOk()).toBe(true);
    });

    it('should skip directory creation if it already exists', async () => {
      vi.mocked(exists).mockResolvedValue(true);

      await initProjectsDirectory();

      // mkdir should not be called for the directory
      expect(mkdir).not.toHaveBeenCalled();
    });

    it('should return success result with created paths info', async () => {
      vi.mocked(exists).mockResolvedValue(false);

      const result = await initProjectsDirectory();

      expect(result.isOk()).toBe(true);
      if (result.isOk()) {
        const value: ProjectsInitResult = result.value;
        expect(value.created).toBeDefined();
        expect(Array.isArray(value.created)).toBe(true);
        expect(value.created).toContain(`${MOCK_ROOT}/Projects`);
      }
    });

    it('should return error Result when mkdir fails', async () => {
      vi.mocked(exists).mockResolvedValue(false);
      vi.mocked(mkdir).mockRejectedValue(new Error('Permission denied'));

      const result = await initProjectsDirectory();

      expect(result.isErr()).toBe(true);
      if (result.isErr()) {
        const error: ProjectsInitError = result.error;
        expect(error.code).toBe('FS_ERROR');
        expect(error.message).toContain('Permission denied');
      }
    });

    it('should return error Result when exists check fails', async () => {
      vi.mocked(exists).mockRejectedValue(new Error('Network error'));

      const result = await initProjectsDirectory();

      expect(result.isErr()).toBe(true);
      if (result.isErr()) {
        expect(result.error.code).toBe('FS_ERROR');
      }
    });

    it('should log creation events', async () => {
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      vi.mocked(exists).mockResolvedValue(false);

      await initProjectsDirectory();

      // Should log something about projects directory creation
      expect(consoleSpy).toHaveBeenCalled();
      const logCalls = consoleSpy.mock.calls.flat().join(' ');
      expect(logCalls).toMatch(/project|creat/i);

      consoleSpy.mockRestore();
    });

    it('should use absolute paths (no BaseDirectory)', async () => {
      vi.mocked(exists).mockResolvedValue(false);

      await initProjectsDirectory();

      // All mkdir calls should use absolute paths
      for (const call of vi.mocked(mkdir).mock.calls) {
        expect(String(call[0])).toMatch(/^\//);
        expect(call[1]).not.toHaveProperty('baseDir');
      }
    });
  });

  describe('Error handling', () => {
    it('should wrap unknown errors in ProjectsInitError', async () => {
      vi.mocked(exists).mockRejectedValue('unknown string error');

      const result = await initProjectsDirectory();

      expect(result.isErr()).toBe(true);
      if (result.isErr()) {
        expect(result.error.code).toBe('FS_ERROR');
        expect(result.error.message).toBeDefined();
      }
    });

    it('should preserve original error in ProjectsInitError', async () => {
      const originalError = new Error('Original error message');
      vi.mocked(exists).mockRejectedValue(originalError);

      const result = await initProjectsDirectory();

      expect(result.isErr()).toBe(true);
      if (result.isErr()) {
        expect(result.error.cause).toBe(originalError);
      }
    });
  });

});
